import {
  acquireAiProcessingLock,
  callGemini25Flash,
  transcribeVoiceAudio,
  updateFirestoreMessageAiFields,
  type AiEnv,
  type AiExtractionResult,
} from "./ai";
import { getGoogleAccessToken } from "./google-auth";
import { authorizeMediaAccess } from "./media-auth";
import { inspectWorkbookStructure } from "./sheets";
import { findAndResolvePendingToolingContext } from "./tooling";
import { sendStaffMessagePushToOwners } from "./push";
import {
  checkRegisterRateLimit,
  registerPendingStaffAtomically,
  releaseStaffPhoneAtomically,
} from "./staff-register";
import { readLedgerEntry, writeLedgerEntry, writeTransactionToSheet } from "./sheets-writer";
import { validateExtractionForSheet } from "./validation";
import { evaluateOwnerAlert, resolveAlertThresholds } from "./alerts";
import {
  applyDirectionAndCategoryRules,
  findAndResolvePendingGeneralContext,
} from "./classification";
import { normalizeTranscriptWithVocabulary } from "./vocabulary";

export interface Env extends AiEnv {}

const MAX_BYTES = 25 * 1024 * 1024;
const ALLOWED_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/aac",
]);

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

function json(data: unknown, status = 200, origin: string | null = null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(origin),
    },
  });
}

function base64UrlToUint8Array(b64u: string): Uint8Array<ArrayBuffer> {
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64u.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function verifyFirebaseToken(token: string, projectId: string): Promise<{ uid: string; signInProvider: string | null }> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid token format");
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64))) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64))) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    firebase?: { sign_in_provider?: string };
  };

  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported token algorithm");
  if (payload.aud !== projectId) throw new Error("Invalid token audience");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("Invalid token issuer");
  if (!payload.sub) throw new Error("Missing subject");
  if (!payload.exp || payload.exp * 1000 <= Date.now()) throw new Error("Token expired");

  const jwksRes = await fetch(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
  );
  if (!jwksRes.ok) throw new Error("Failed to fetch Google JWKS");
  const jwks = (await jwksRes.json()) as { keys: JsonWebKey[] };
  const jwk = jwks.keys.find((k) => (k as { kid?: string }).kid === header.kid);
  if (!jwk) throw new Error("Matching signing key not found");

  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );

  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64UrlToUint8Array(sigB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`),
  );
  if (!ok) throw new Error("Invalid token signature");

  return { uid: payload.sub, signInProvider: payload.firebase?.sign_in_provider ?? null };
}

async function verifyActiveStaff(token: string, uid: string, projectId: string): Promise<{ role: "owner" | "staff" }> {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/staff_profiles/${uid}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error("Staff profile not found or unauthorized");

  const doc = (await res.json()) as {
    fields?: {
      is_active?: { booleanValue?: boolean };
      approval_status?: { stringValue?: string };
      role?: { stringValue?: string };
    };
  };

  const isActive = doc.fields?.is_active?.booleanValue === true;
  const status = doc.fields?.approval_status?.stringValue;
  const role = doc.fields?.role?.stringValue;

  if (!isActive || status !== "approved" || (role !== "owner" && role !== "staff")) {
    throw new Error("Account is not active or approved");
  }
  return { role };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin");
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const url = new URL(request.url);
    const authHeader = request.headers.get("Authorization") ?? "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) return json({ error: "Missing Authorization Bearer token" }, 401, origin);

    let uid: string;
    let signInProvider: string | null = null;
    try {
      const verified = await verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID);
      uid = verified.uid;
      signInProvider = verified.signInProvider;
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Unauthorized" }, 403, origin);
    }

    // Anonymous staff registration endpoint runs BEFORE verifyActiveStaff
    if (request.method === "POST" && url.pathname === "/staff/register") {
      if (signInProvider !== "anonymous") {
        return json(
          { error: "Anonymous authentication is required for staff registration." },
          403,
          origin,
        );
      }
      const clientIp = request.headers.get("CF-Connecting-IP")?.trim() ?? "";
      if (!clientIp || !/^[0-9a-fA-F.:]+$/.test(clientIp)) {
        return json({ error: "Missing or invalid client IP header." }, 400, origin);
      }
      const ipLimit = checkRegisterRateLimit(`ip:${clientIp}`);
      const uidLimit = checkRegisterRateLimit(`uid:${uid}`);
      if (!ipLimit.allowed || !uidLimit.allowed) {
        const retryAfter = Math.max(ipLimit.retryAfterSec, uidLimit.retryAfterSec);
        return new Response(
          JSON.stringify({ error: "Too many registration attempts. Please try again later." }),
          {
            status: 429,
            headers: {
              ...corsHeaders(origin),
              "Content-Type": "application/json",
              "Retry-After": String(retryAfter),
            },
          },
        );
      }

      if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        return json({ error: "GOOGLE_SERVICE_ACCOUNT_JSON secret is not configured." }, 503, origin);
      }
      const rawBody = await request.text();
      if (rawBody.length > 2048) {
        return json({ error: "Request body too large." }, 413, origin);
      }
      let body: { fullName?: string; phoneNumber?: string } = {};
      try {
        body = JSON.parse(rawBody || "{}") as { fullName?: string; phoneNumber?: string };
      } catch {
        return json({ error: "Invalid JSON body." }, 400, origin);
      }
      try {
        const googleToken = await getGoogleAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON, [
          "https://www.googleapis.com/auth/datastore",
        ]);
        const result = await registerPendingStaffAtomically({
          projectId: env.FIREBASE_PROJECT_ID,
          accessToken: googleToken,
          uid,
          fullName: String(body.fullName ?? ""),
          phoneNumber: String(body.phoneNumber ?? ""),
        });
        if (!result.ok) {
          return json({ error: result.error }, result.status, origin);
        }
        return json({ ok: true, uid: result.uid, phone_number: result.phone, approval_status: "pending" }, 200, origin);
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : "Registration error" }, 502, origin);
      }
    }

    let role: "owner" | "staff";
    try {
      const staffInfo = await verifyActiveStaff(token, uid, env.FIREBASE_PROJECT_ID);
      role = staffInfo.role;
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Unauthorized" }, 403, origin);
    }

    // Owner-only: deactivate an old staff UID and release its phone_registry entry atomically
    if (request.method === "POST" && url.pathname === "/staff/release-phone") {
      if (role !== "owner") {
        return json({ error: "Owner privileges required." }, 403, origin);
      }
      if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        return json({ error: "GOOGLE_SERVICE_ACCOUNT_JSON secret is not configured." }, 503, origin);
      }
      const body = (await request.json().catch(() => ({}))) as {
        staffUid?: string;
        phoneNumber?: string;
      };
      try {
        const googleToken = await getGoogleAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON, [
          "https://www.googleapis.com/auth/datastore",
        ]);
        const result = await releaseStaffPhoneAtomically({
          projectId: env.FIREBASE_PROJECT_ID,
          accessToken: googleToken,
          staffUid: String(body.staffUid ?? ""),
          phoneNumber: String(body.phoneNumber ?? ""),
        });
        if (!result.ok) {
          return json({ error: result.error }, result.status, origin);
        }
        return json({ ok: true, staffUid: result.staffUid, phone_number: result.phone }, 200, origin);
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : "Release phone error" }, 502, origin);
      }
    }

    // Staff message push notification to owner devices (FCM HTTP v1, deduplicated)
    if (request.method === "POST" && url.pathname === "/push/notify-message") {
      if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        return json({ error: "GOOGLE_SERVICE_ACCOUNT_JSON secret is not configured." }, 503, origin);
      }
      const body = (await request.json().catch(() => ({}))) as { messageId?: string };
      const messageId = body.messageId?.trim();
      if (!messageId) {
        return json({ error: "Missing messageId." }, 400, origin);
      }
      try {
        const [datastoreToken, fcmToken] = await Promise.all([
          getGoogleAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON, [
            "https://www.googleapis.com/auth/datastore",
          ]),
          getGoogleAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON, [
            "https://www.googleapis.com/auth/firebase.messaging",
          ]),
        ]);
        const result = await sendStaffMessagePushToOwners({
          projectId: env.FIREBASE_PROJECT_ID,
          datastoreToken,
          fcmToken,
          callerUid: uid,
          callerRole: role,
          messageId,
        });
        if (!result.ok) {
          return json({ error: result.error }, result.status, origin);
        }
        return json(result, 200, origin);
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : "Push notification failed" }, 502, origin);
      }
    }

    if (request.method === "POST" && url.pathname === "/upload") {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return json({ error: "Missing file field" }, 400, origin);
      }

      const mime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!ALLOWED_MIMES.has(mime)) {
        return json({ error: `Unsupported MIME type: ${mime || "unknown"}` }, 400, origin);
      }
      if (file.size <= 0 || file.size > MAX_BYTES) {
        return json({ error: "File size must be between 1 byte and 25 MB" }, 400, origin);
      }

      const safeName =
        file.name
          .trim()
          .replace(/[^a-zA-Z0-9._-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 80) || "attachment";

      const key = `ops-media/${uid}/${Date.now()}-${crypto.randomUUID()}-${safeName}`;
      const supabaseUrl = env.SUPABASE_URL.replace(/\/+$/, "");
      const bucket = env.SUPABASE_BUCKET || "ops-chat-media";

      const uploadRes = await fetch(`${supabaseUrl}/storage/v1/object/${bucket}/${key}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          "Content-Type": mime,
          "x-upsert": "false",
        },
        body: await file.arrayBuffer(),
      });

      if (!uploadRes.ok) {
        const errText = await uploadRes.text().catch(() => "Storage upload failed");
        return json({ error: `Storage upload failed: ${errText}` }, 502, origin);
      }

      return json({ ok: true, key, mime, size: file.size }, 200, origin);
    }

    if (request.method === "GET" && url.pathname === "/media") {
      const key = url.searchParams.get("key") ?? "";
      const messageId = (url.searchParams.get("messageId") ?? "").trim();
      if (!key.startsWith("ops-media/")) {
        return json({ error: "Invalid media key" }, 400, origin);
      }
      if (!messageId) {
        return json({ error: "Missing messageId for authorized media retrieval" }, 400, origin);
      }
      if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        return json({ error: "GOOGLE_SERVICE_ACCOUNT_JSON secret is not configured." }, 503, origin);
      }

      const firestoreToken = await getGoogleAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON, [
        "https://www.googleapis.com/auth/datastore",
      ]);
      const msgRes = await fetch(
        `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/ops_messages/${encodeURIComponent(messageId)}`,
        { headers: { Authorization: `Bearer ${firestoreToken}` } },
      );

      let authMessage: {
        attachmentKey: string | null;
        conversationStaffId: string | null;
        createdAtMs: number | null;
      } | null = null;

      if (msgRes.ok) {
        const msgJson = (await msgRes.json()) as {
          fields?: {
            attachment_key?: { stringValue?: string };
            conversation_staff_id?: { stringValue?: string };
            created_at?: { timestampValue?: string; stringValue?: string };
          };
        };
        const createdStr =
          msgJson.fields?.created_at?.timestampValue ?? msgJson.fields?.created_at?.stringValue ?? null;
        authMessage = {
          attachmentKey: msgJson.fields?.attachment_key?.stringValue ?? null,
          conversationStaffId: msgJson.fields?.conversation_staff_id?.stringValue ?? null,
          createdAtMs: createdStr ? Date.parse(createdStr) : null,
        };
      } else if (msgRes.status !== 404) {
        return json({ error: `Failed to verify message access (${msgRes.status})` }, 502, origin);
      }

      const authCheck = authorizeMediaAccess({
        role,
        uid,
        requestedKey: key,
        message: authMessage,
      });
      if (!authCheck.allowed) {
        return json({ error: authCheck.error }, authCheck.status, origin);
      }

      const supabaseUrl = env.SUPABASE_URL.replace(/\/+$/, "");
      const bucket = env.SUPABASE_BUCKET || "ops-chat-media";

      const mediaRes = await fetch(`${supabaseUrl}/storage/v1/object/authenticated/${bucket}/${key}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        },
      });

      if (!mediaRes.ok) {
        return json({ error: "Not found" }, mediaRes.status === 404 ? 404 : 502, origin);
      }

      return new Response(mediaRes.body, {
        status: 200,
        headers: {
          "Content-Type": mediaRes.headers.get("Content-Type") ?? "application/octet-stream",
          "Cache-Control": "private, max-age=300",
          ...corsHeaders(origin),
        },
      });
    }

    if (request.method === "GET" && url.pathname === "/ai/inspect-sheet") {
      if (role !== "owner") {
        return json({ error: "Owner privileges required." }, 403, origin);
      }
      if (!env.GOOGLE_SERVICE_ACCOUNT_JSON || !env.GOOGLE_SPREADSHEET_ID) {
        return json({ error: "GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SPREADSHEET_ID not configured." }, 503, origin);
      }
      try {
        const googleToken = await getGoogleAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON, [
          "https://www.googleapis.com/auth/spreadsheets.readonly",
        ]);
        const inspection = await inspectWorkbookStructure({
          accessToken: googleToken,
          spreadsheetId: env.GOOGLE_SPREADSHEET_ID,
        });
        return json({ ok: true, inspection }, 200, origin);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Sheet inspection failed";
        const code = msg.startsWith("INVALID_SERVICE_ACCOUNT_SECRET")
          ? "INVALID_SERVICE_ACCOUNT_SECRET"
          : msg.startsWith("GOOGLE_OAUTH_FAILED")
            ? "GOOGLE_OAUTH_FAILED"
            : msg.startsWith("SHEETS_METADATA_ERROR")
              ? "SHEETS_METADATA_ERROR"
              : "SHEET_INSPECT_ERROR";
        return json({ error: msg, code }, 502, origin);
      }
    }

    if (request.method === "POST" && url.pathname === "/ai/process") {
      const body = (await request.json().catch(() => ({}))) as { messageId?: string };
      const messageId = body.messageId?.trim();
      if (!messageId) {
        return json({ error: "Missing messageId" }, 400, origin);
      }

      if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        return json({ error: "GOOGLE_SERVICE_ACCOUNT_JSON secret is not configured." }, 503, origin);
      }

      const googleToken = await getGoogleAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON, [
        "https://www.googleapis.com/auth/datastore",
        "https://www.googleapis.com/auth/spreadsheets",
      ]);
      const idempotencyKey = `ops_msg_${messageId}`;

      // Recovery check: if Sheets write already succeeded in a prior crashed run, recover Firestore safely
      const existingLedger = await readLedgerEntry({
        projectId: env.FIREBASE_PROJECT_ID,
        accessToken: googleToken,
        idempotencyKey,
      });
      if (existingLedger.found && existingLedger.status !== "pending_info" && existingLedger.status !== "sync_failed") {
        if (existingLedger.status === "writing") {
          await updateFirestoreMessageAiFields({
            projectId: env.FIREBASE_PROJECT_ID,
            token: googleToken,
            messageId,
            fields: {
              ai_status: "needs_review",
              ledger_status: "conflict",
              sheets_sync_status: "failed",
              alert_level: "red",
              alert_type: "duplicate_conflict",
              alert_reason: "Previous spreadsheet write may have been interrupted; verify sheet before retrying.",
              ai_error: "Previous spreadsheet write may have been interrupted; verify sheet before retrying.",
              ai_updated_at: new Date(),
            },
          });
          return json({ ok: true, status: "needs_review", idempotent: true, alertLevel: "red" }, 200, origin);
        }
        await updateFirestoreMessageAiFields({
          projectId: env.FIREBASE_PROJECT_ID,
          token: googleToken,
          messageId,
          fields: {
            ai_status: "logged",
            ledger_status: "saved",
            sheets_sync_status: "synced",
            alert_level: "info",
            ai_sheet_ref: {
              sheet: existingLedger.sheet ?? "",
              rowNumbers: existingLedger.rowNumbers ?? [],
              idempotencyKey,
            },
            ai_error: null,
            ai_updated_at: new Date(),
          },
        });
        return json({ ok: true, status: "logged", recovered: true, idempotent: true }, 200, origin);
      }

      const lock = await acquireAiProcessingLock({
        projectId: env.FIREBASE_PROJECT_ID,
        accessToken: googleToken,
        messageId,
      });

      if (!lock.acquired) {
        if (lock.reason === "not_found") {
          return json({ error: "Message not found" }, 404, origin);
        }
        return json({ ok: true, status: lock.reason, idempotent: true }, 200, origin);
      }

      // Server-side guard: owner replies to staff must never enter the AI/Sheets pipeline
      if (lock.message.senderRole === "owner" && lock.message.recipientId) {
        await updateFirestoreMessageAiFields({
          projectId: env.FIREBASE_PROJECT_ID,
          token: googleToken,
          messageId,
          fields: {
            ai_status: "ignored",
            ai_error: null,
            ai_updated_at: new Date(),
          },
        }).catch(() => {});
        return json({ ok: true, status: "ignored", reason: "owner_reply" }, 200, origin);
      }

      if (!env.GEMINI_API_KEY) {
        await updateFirestoreMessageAiFields({
          projectId: env.FIREBASE_PROJECT_ID,
          token: googleToken,
          messageId,
          fields: {
            ai_status: "failed",
            ai_error: "GEMINI_API_KEY secret is not configured on the Worker.",
            ai_updated_at: new Date(),
          },
        }).catch(() => {});
        return json({ error: "GEMINI_API_KEY secret is not configured." }, 503, origin);
      }

      try {
        let textBody = lock.message.body;
        const attachmentKey = lock.message.attachmentKey;
        const messageType = lock.message.messageType;
        let savedTranscript = lock.message.aiTranscript;
        let uncertainSpans = lock.message.transcriptUncertainSpans;
        let mediaBytes: ArrayBuffer | null = null;
        let mediaMime: string | null = null;

        // Stage 1: Dedicated Voice-Note Transcription (reuses existing attachment_key; never re-transcribes if completed)
        if (messageType === "voice") {
          if (lock.message.transcriptStatus !== "completed" || !savedTranscript) {
            if (!attachmentKey || !attachmentKey.startsWith("ops-media/")) {
              throw new Error("Voice message is missing valid attachment_key.");
            }
            const supabaseUrl = env.SUPABASE_URL.replace(/\/+$/, "");
            const bucket = env.SUPABASE_BUCKET || "ops-chat-media";
            const mediaRes = await fetch(
              `${supabaseUrl}/storage/v1/object/authenticated/${bucket}/${attachmentKey}`,
              {
                headers: {
                  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
                  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
                },
              },
            );
            if (!mediaRes.ok) {
              throw new Error(`Failed to retrieve private audio (${mediaRes.status}).`);
            }
            const audioMime = mediaRes.headers.get("Content-Type")?.split(";")[0]?.trim() || "audio/wav";
            const audioBytes = await mediaRes.arrayBuffer();

            try {
              const tRes = await transcribeVoiceAudio({
                apiKey: env.GEMINI_API_KEY,
                mediaBytes: audioBytes,
                mediaMime: audioMime,
              });
              savedTranscript = tRes.transcript;
              uncertainSpans = tRes.uncertain_segments ?? [];

              await updateFirestoreMessageAiFields({
                projectId: env.FIREBASE_PROJECT_ID,
                token: googleToken,
                messageId,
                fields: {
                  ai_transcript: savedTranscript,
                  transcript_status: "completed",
                  transcript_language: tRes.language,
                  transcript_confidence: tRes.confidence,
                  transcript_uncertain_spans: uncertainSpans,
                  transcript_error: null,
                  ai_updated_at: new Date(),
                },
              });
            } catch (tErr) {
              const tMsg = tErr instanceof Error ? tErr.message : "Audio transcription failed.";
              await updateFirestoreMessageAiFields({
                projectId: env.FIREBASE_PROJECT_ID,
                token: googleToken,
                messageId,
                fields: {
                  transcript_status: "failed",
                  transcript_error: tMsg,
                  ai_status: "failed",
                  ai_error: `Transcription failed: ${tMsg}`,
                  ai_updated_at: new Date(),
                },
              }).catch(() => {});
              return json({ error: tMsg, stage: "transcription" }, 500, origin);
            }
          }
          // Stage 2 uses the saved transcript (never re-sends audio)
          textBody = savedTranscript;
        } else if (attachmentKey && attachmentKey.startsWith("ops-media/")) {
          const supabaseUrl = env.SUPABASE_URL.replace(/\/+$/, "");
          const bucket = env.SUPABASE_BUCKET || "ops-chat-media";
          const mediaRes = await fetch(
            `${supabaseUrl}/storage/v1/object/authenticated/${bucket}/${attachmentKey}`,
            {
              headers: {
                Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
                apikey: env.SUPABASE_SERVICE_ROLE_KEY,
              },
            },
          );
          if (mediaRes.ok) {
            mediaMime = mediaRes.headers.get("Content-Type")?.split(";")[0]?.trim() ?? null;
            mediaBytes = await mediaRes.arrayBuffer();
          }
        }

        // Preserve raw transcript and apply context-aware Indian brand/marketplace normalization
        const rawTranscriptText = savedTranscript ?? textBody ?? "";
        const vocabNorm = normalizeTranscriptWithVocabulary(rawTranscriptText);
        const textForExtraction = vocabNorm.normalizedTranscript || textBody;

        // Stage 2: Hindi / English / Hinglish Business Extraction
        const rawExtraction = await callGemini25Flash({
          apiKey: env.GEMINI_API_KEY,
          text: textForExtraction,
          mediaBytes,
          mediaMime,
        });
        if (rawTranscriptText && !rawExtraction.transcript) {
          rawExtraction.transcript = rawTranscriptText;
        }

        // Enforce deterministic transaction direction & category classification safety
        const classified = applyDirectionAndCategoryRules(
          vocabNorm.normalizedTranscript || rawTranscriptText,
          rawExtraction,
        );
        const extraction = classified.extraction;

        const alertThresholds = resolveAlertThresholds(env);
        let effectiveExtraction = extraction;
        let effectiveIdempotencyKey = idempotencyKey;
        let resolvedOriginalMessageId: string | null = null;

        let validation = validateExtractionForSheet(effectiveExtraction, { uncertainSpans });
        if (vocabNorm.entityUncertain && vocabNorm.clarificationQuestion) {
          validation = {
            valid: false,
            status: "needs_review",
            reason: vocabNorm.clarificationQuestion,
          };
        } else if (classified.needsDirectionClarification && classified.clarificationQuestion) {
          validation = {
            valid: false,
            status: "needs_review",
            reason: classified.clarificationQuestion,
          };
        }

        const hasReplyDateOnly =
          extraction.category === "general_chat" &&
          typeof extraction.extracted?.date === "string" &&
          extraction.extracted.date.trim().length > 0;
        const isShortEntityReply =
          extraction.category === "general_chat" &&
          /\b(blink\s*it|blanket|cash|upi|bank)\b/i.test(rawTranscriptText);
        let partialUpdateOriginalId: string | null = null;

        if (
          !validation.valid &&
          ((validation.status === "needs_review" && extraction.category === "TOOLING") || hasReplyDateOnly)
        ) {
          const ctx = await findAndResolvePendingToolingContext({
            projectId: env.FIREBASE_PROJECT_ID,
            accessToken: googleToken,
            currentMessageId: messageId,
            replyExtraction: extraction,
          });
          if (ctx.status === "resolved") {
            effectiveExtraction = ctx.mergedExtraction;
            effectiveIdempotencyKey = `ops_msg_${ctx.originalMessageId}`;
            resolvedOriginalMessageId = ctx.originalMessageId;
            validation = validateExtractionForSheet(effectiveExtraction, { uncertainSpans });
          } else if (ctx.status === "ambiguous" || ctx.status === "still_incomplete") {
            validation = { valid: false, status: "needs_review", reason: ctx.reason };
          }
        }

        // General non-Tooling pending_info clarification resolver (multi-turn safe, preserves original category & ID)
        if (
          !validation.valid &&
          !resolvedOriginalMessageId &&
          extraction.category !== "TOOLING" &&
          (validation.status === "needs_review" || hasReplyDateOnly || isShortEntityReply)
        ) {
          const gCtx = await findAndResolvePendingGeneralContext({
            projectId: env.FIREBASE_PROJECT_ID,
            accessToken: googleToken,
            currentMessageId: messageId,
            replyExtraction: extraction,
            replyText: vocabNorm.normalizedTranscript || rawTranscriptText,
          });
          if (gCtx.status === "resolved") {
            effectiveExtraction = gCtx.mergedExtraction;
            effectiveIdempotencyKey = `ops_msg_${gCtx.originalMessageId}`;
            resolvedOriginalMessageId = gCtx.originalMessageId;
            validation = validateExtractionForSheet(effectiveExtraction, { uncertainSpans });
          } else if (gCtx.status === "still_incomplete") {
            effectiveExtraction = gCtx.mergedExtraction;
            effectiveIdempotencyKey = `ops_msg_${gCtx.originalMessageId}`;
            partialUpdateOriginalId = gCtx.originalMessageId;
            validation = { valid: false, status: "needs_review", reason: gCtx.reason };
          } else if (gCtx.status === "ambiguous") {
            validation = { valid: false, status: "needs_review", reason: gCtx.reason };
          }
        }

        if (!validation.valid) {
          const isPendingInfo =
            validation.status === "needs_review" && effectiveExtraction.category !== "general_chat";
          const pendingFields = isPendingInfo
            ? Array.from(
                new Set([
                  ...(effectiveExtraction.missing_or_uncertain_fields ?? []),
                  ...vocabNorm.uncertainEntities,
                ]),
              )
            : [];
          const pendingAlert = evaluateOwnerAlert({
            extraction: effectiveExtraction,
            entityUncertain: vocabNorm.entityUncertain,
            thresholds: alertThresholds,
          });

          // Persist available extracted data immediately in Firestore ledger without blocking on owner approval
          if (isPendingInfo) {
            await writeLedgerEntry({
              projectId: env.FIREBASE_PROJECT_ID,
              accessToken: googleToken,
              idempotencyKey: effectiveIdempotencyKey,
              messageId: partialUpdateOriginalId ?? resolvedOriginalMessageId ?? messageId,
              status: "pending_info",
              sheet: effectiveExtraction.category,
              rowNumbers: [],
              rawTranscript: vocabNorm.rawTranscript || null,
              normalizedTranscript: vocabNorm.normalizedTranscript || null,
              pendingFields,
              alertLevel: pendingAlert.alertLevel,
            }).catch(() => {});
          }

          if (partialUpdateOriginalId) {
            // Update the original pending message with newly clarified fields (no duplicate transaction!)
            await updateFirestoreMessageAiFields({
              projectId: env.FIREBASE_PROJECT_ID,
              token: googleToken,
              messageId: partialUpdateOriginalId,
              fields: {
                ai_status: "needs_review",
                ai_category: effectiveExtraction.category,
                ai_summary: effectiveExtraction.summary,
                ai_extracted: effectiveExtraction,
                pending_fields: pendingFields,
                clarification_question: validation.reason,
                ledger_status: "pending_info",
                sheets_sync_status: "pending_info",
                alert_level: pendingAlert.alertLevel,
                alert_type: pendingAlert.alertType,
                alert_reason: pendingAlert.alertReason,
                ai_error: validation.reason,
                ai_updated_at: new Date(),
              },
            });
            await updateFirestoreMessageAiFields({
              projectId: env.FIREBASE_PROJECT_ID,
              token: googleToken,
              messageId,
              fields: {
                ai_status: "ignored",
                ai_category: effectiveExtraction.category,
                ai_summary: `Updated pending entry (${partialUpdateOriginalId}): awaiting remaining fields.`,
                ledger_status: "not_saved",
                sheets_sync_status: "skipped",
                alert_level: "none",
                ai_error: null,
                ai_updated_at: new Date(),
              },
            });
            return json(
              {
                ok: true,
                status: "needs_review",
                updatedOriginalMessageId: partialUpdateOriginalId,
                pendingFields,
                clarificationQuestion: validation.reason,
                extraction: effectiveExtraction,
              },
              200,
              origin,
            );
          }

          await updateFirestoreMessageAiFields({
            projectId: env.FIREBASE_PROJECT_ID,
            token: googleToken,
            messageId,
            fields: {
              ai_status: validation.status,
              ai_category: effectiveExtraction.category,
              ai_transcript: effectiveExtraction.transcript ?? null,
              raw_transcript: vocabNorm.rawTranscript || null,
              normalized_transcript: vocabNorm.normalizedTranscript || null,
              ai_summary: effectiveExtraction.summary,
              ai_extracted: effectiveExtraction,
              pending_fields: pendingFields,
              clarification_question: isPendingInfo ? validation.reason : null,
              ledger_status: isPendingInfo ? "pending_info" : "not_saved",
              sheets_sync_status: isPendingInfo ? "pending_info" : "skipped",
              alert_level: validation.status === "ignored" ? "none" : pendingAlert.alertLevel,
              alert_type: validation.status === "ignored" ? null : pendingAlert.alertType,
              alert_reason: validation.status === "ignored" ? null : pendingAlert.alertReason,
              ai_error: validation.status === "ignored" ? null : validation.reason,
              ai_updated_at: new Date(),
            },
          });
          return json(
            {
              ok: true,
              status: validation.status,
              pendingFields,
              clarificationQuestion: isPendingInfo ? validation.reason : null,
              alertLevel: validation.status === "ignored" ? "none" : pendingAlert.alertLevel,
              extraction: effectiveExtraction,
            },
            200,
            origin,
          );
        }

        if (!env.GOOGLE_SPREADSHEET_ID) {
          const cfgAlert = evaluateOwnerAlert({
            extraction: effectiveExtraction,
            sheetsSyncFailed: true,
            thresholds: alertThresholds,
          });
          await updateFirestoreMessageAiFields({
            projectId: env.FIREBASE_PROJECT_ID,
            token: googleToken,
            messageId,
            fields: {
              ai_status: "needs_review",
              ai_category: effectiveExtraction.category,
              ai_transcript: effectiveExtraction.transcript ?? null,
              raw_transcript: vocabNorm.rawTranscript || null,
              normalized_transcript: vocabNorm.normalizedTranscript || null,
              ai_summary: effectiveExtraction.summary,
              ai_extracted: effectiveExtraction,
              ledger_status: "saved",
              sheets_sync_status: "failed",
              alert_level: cfgAlert.alertLevel,
              alert_type: cfgAlert.alertType,
              alert_reason: "GOOGLE_SPREADSHEET_ID not configured.",
              ai_error: "GOOGLE_SPREADSHEET_ID not configured.",
              ai_updated_at: new Date(),
            },
          });
          return json({ ok: true, status: "needs_review", extraction: effectiveExtraction }, 200, origin);
        }

        if (resolvedOriginalMessageId) {
          const prevLedger = await readLedgerEntry({
            projectId: env.FIREBASE_PROJECT_ID,
            accessToken: googleToken,
            idempotencyKey: effectiveIdempotencyKey,
          });
          if (prevLedger.found && prevLedger.status === "written") {
            await updateFirestoreMessageAiFields({
              projectId: env.FIREBASE_PROJECT_ID,
              token: googleToken,
              messageId,
              fields: {
                ai_status: "ignored",
                ai_error: `Already resolved pending tooling entry (${resolvedOriginalMessageId}).`,
                ai_updated_at: new Date(),
              },
            });
            return json({ ok: true, status: "ignored", idempotent: true }, 200, origin);
          }
        }

        await writeLedgerEntry({
          projectId: env.FIREBASE_PROJECT_ID,
          accessToken: googleToken,
          idempotencyKey: effectiveIdempotencyKey,
          messageId: resolvedOriginalMessageId ?? messageId,
          status: "writing",
          sheet: effectiveExtraction.category,
          rowNumbers: [],
          rawTranscript: vocabNorm.rawTranscript || null,
          normalizedTranscript: vocabNorm.normalizedTranscript || null,
        });

        let writeResult: Awaited<ReturnType<typeof writeTransactionToSheet>>;
        try {
          writeResult = await writeTransactionToSheet({
            accessToken: googleToken,
            spreadsheetId: env.GOOGLE_SPREADSHEET_ID,
            idempotencyKey: effectiveIdempotencyKey,
            extraction: effectiveExtraction,
          });
        } catch (sheetErr) {
          const sheetErrMsg = sheetErr instanceof Error ? sheetErr.message : "Google Sheets write failed";
          const syncAlert = evaluateOwnerAlert({
            extraction: effectiveExtraction,
            sheetsSyncFailed: true,
            thresholds: alertThresholds,
          });
          await writeLedgerEntry({
            projectId: env.FIREBASE_PROJECT_ID,
            accessToken: googleToken,
            idempotencyKey: effectiveIdempotencyKey,
            messageId: resolvedOriginalMessageId ?? messageId,
            status: "sync_failed",
            sheet: effectiveExtraction.category,
            rowNumbers: [],
            rawTranscript: vocabNorm.rawTranscript || null,
            normalizedTranscript: vocabNorm.normalizedTranscript || null,
            lastSyncError: sheetErrMsg,
            alertLevel: "red",
          }).catch(() => {});
          await updateFirestoreMessageAiFields({
            projectId: env.FIREBASE_PROJECT_ID,
            token: googleToken,
            messageId,
            fields: {
              ai_status: "failed",
              ai_category: effectiveExtraction.category,
              ai_transcript: effectiveExtraction.transcript ?? null,
              raw_transcript: vocabNorm.rawTranscript || null,
              normalized_transcript: vocabNorm.normalizedTranscript || null,
              ai_summary: effectiveExtraction.summary,
              ai_extracted: effectiveExtraction,
              ledger_status: "saved",
              sheets_sync_status: "failed",
              alert_level: syncAlert.alertLevel,
              alert_type: syncAlert.alertType,
              alert_reason: syncAlert.alertReason,
              ai_error: sheetErrMsg,
              ai_updated_at: new Date(),
            },
          });
          return json({ error: sheetErrMsg, ledgerStatus: "saved", sheetsSyncStatus: "failed", alertLevel: "red" }, 502, origin);
        }

        if (!writeResult.written) {
          const conflictAlert = evaluateOwnerAlert({
            extraction: effectiveExtraction,
            duplicateConflict: /already|duplicate|conflict/i.test(writeResult.needsReviewReason),
            thresholds: alertThresholds,
          });
          await writeLedgerEntry({
            projectId: env.FIREBASE_PROJECT_ID,
            accessToken: googleToken,
            idempotencyKey: effectiveIdempotencyKey,
            messageId: resolvedOriginalMessageId ?? messageId,
            status: "pending_info",
            sheet: effectiveExtraction.category,
            rowNumbers: [],
            rawTranscript: vocabNorm.rawTranscript || null,
            normalizedTranscript: vocabNorm.normalizedTranscript || null,
            lastSyncError: writeResult.needsReviewReason,
            alertLevel: conflictAlert.alertLevel,
          }).catch(() => {});
          await updateFirestoreMessageAiFields({
            projectId: env.FIREBASE_PROJECT_ID,
            token: googleToken,
            messageId,
            fields: {
              ai_status: "needs_review",
              ai_category: effectiveExtraction.category,
              ai_transcript: effectiveExtraction.transcript ?? null,
              raw_transcript: vocabNorm.rawTranscript || null,
              normalized_transcript: vocabNorm.normalizedTranscript || null,
              ai_summary: effectiveExtraction.summary,
              ai_extracted: effectiveExtraction,
              ledger_status: "saved",
              sheets_sync_status: "pending_info",
              clarification_question: writeResult.needsReviewReason,
              alert_level: conflictAlert.alertLevel,
              alert_type: conflictAlert.alertType,
              alert_reason: conflictAlert.alertReason,
              ai_error: writeResult.needsReviewReason,
              ai_updated_at: new Date(),
            },
          });
          return json({ ok: true, status: "needs_review", extraction: effectiveExtraction }, 200, origin);
        }

        const successAlert = evaluateOwnerAlert({
          extraction: effectiveExtraction,
          thresholds: alertThresholds,
        });

        await writeLedgerEntry({
          projectId: env.FIREBASE_PROJECT_ID,
          accessToken: googleToken,
          idempotencyKey: effectiveIdempotencyKey,
          messageId: resolvedOriginalMessageId ?? messageId,
          status: "written",
          sheet: writeResult.sheet,
          rowNumbers: writeResult.rowNumbers,
          rawTranscript: vocabNorm.rawTranscript || null,
          normalizedTranscript: vocabNorm.normalizedTranscript || null,
          pendingFields: [],
          alertLevel: successAlert.alertLevel,
        });

        if (resolvedOriginalMessageId) {
          // Preserve original pending message audit history and record resolution explicitly.
          await updateFirestoreMessageAiFields({
            projectId: env.FIREBASE_PROJECT_ID,
            token: googleToken,
            messageId: resolvedOriginalMessageId,
            fields: {
              ai_status: "logged",
              ai_category: effectiveExtraction.category,
              ai_summary: effectiveExtraction.summary,
              ai_extracted: effectiveExtraction,
              pending_fields: [],
              clarification_question: null,
              ledger_status: "saved",
              sheets_sync_status: "synced",
              alert_level: successAlert.alertLevel,
              alert_type: successAlert.alertType,
              alert_reason: successAlert.alertReason,
              ai_sheet_ref: {
                sheet: writeResult.sheet,
                rowNumbers: writeResult.rowNumbers,
                idempotencyKey: effectiveIdempotencyKey,
              },
              ai_error: null,
              ai_resolved_by_message_id: messageId,
              ai_updated_at: new Date(),
            },
          });
          await updateFirestoreMessageAiFields({
            projectId: env.FIREBASE_PROJECT_ID,
            token: googleToken,
            messageId,
            fields: {
              ai_status: "ignored",
              ai_category: effectiveExtraction.category,
              ai_summary: `Resolved pending tooling entry: ${effectiveExtraction.summary}`,
              ledger_status: "not_saved",
              sheets_sync_status: "skipped",
              alert_level: "none",
              ai_error: null,
              ai_updated_at: new Date(),
            },
          });
          return json({ ok: true, status: "logged", resolvedOriginalMessageId, sheetRef: writeResult, alertLevel: successAlert.alertLevel, extraction: effectiveExtraction }, 200, origin);
        }

        await updateFirestoreMessageAiFields({
          projectId: env.FIREBASE_PROJECT_ID,
          token: googleToken,
          messageId,
          fields: {
            ai_status: "logged",
            ai_category: effectiveExtraction.category,
            ai_transcript: effectiveExtraction.transcript ?? null,
            raw_transcript: vocabNorm.rawTranscript || null,
            normalized_transcript: vocabNorm.normalizedTranscript || null,
            ai_summary: effectiveExtraction.summary,
            ai_extracted: effectiveExtraction,
            pending_fields: [],
            clarification_question: null,
            ledger_status: "saved",
            sheets_sync_status: "synced",
            alert_level: successAlert.alertLevel,
            alert_type: successAlert.alertType,
            alert_reason: successAlert.alertReason,
            ai_sheet_ref: {
              sheet: writeResult.sheet,
              rowNumbers: writeResult.rowNumbers,
              idempotencyKey: effectiveIdempotencyKey,
            },
            ai_error: null,
            ai_updated_at: new Date(),
          },
        });
        return json({ ok: true, status: "logged", sheetRef: writeResult, alertLevel: successAlert.alertLevel, extraction: effectiveExtraction }, 200, origin);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "AI processing failed";
        await updateFirestoreMessageAiFields({
          projectId: env.FIREBASE_PROJECT_ID,
          token: googleToken,
          messageId,
          fields: {
            ai_status: "failed",
            ai_error: msg,
            ai_updated_at: new Date(),
          },
        }).catch(() => {});
        return json({ error: msg }, 500, origin);
      }
    }

    if (request.method === "POST" && url.pathname === "/ai/review") {
      if (role !== "owner") {
        return json({ error: "Owner privileges required." }, 403, origin);
      }
      if (!env.GOOGLE_SERVICE_ACCOUNT_JSON || !env.GOOGLE_SPREADSHEET_ID) {
        return json({ error: "Google credentials or spreadsheet ID not configured." }, 503, origin);
      }

      const body = (await request.json().catch(() => ({}))) as {
        messageId?: string;
        decision?: "approve" | "reject";
        extraction?: AiExtractionResult;
      };
      const messageId = body.messageId?.trim();
      if (!messageId || (body.decision !== "approve" && body.decision !== "reject")) {
        return json({ error: "Missing messageId or valid decision (approve/reject)." }, 400, origin);
      }

      const googleToken = await getGoogleAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON, [
        "https://www.googleapis.com/auth/datastore",
        "https://www.googleapis.com/auth/spreadsheets",
      ]);

      if (body.decision === "reject") {
        await updateFirestoreMessageAiFields({
          projectId: env.FIREBASE_PROJECT_ID,
          token: googleToken,
          messageId,
          fields: {
            ai_status: "ignored",
            ai_error: "Rejected by owner",
            ai_updated_at: new Date(),
          },
        });
        return json({ ok: true, status: "ignored" }, 200, origin);
      }

      if (!body.extraction) {
        return json({ error: "Missing extraction payload to approve." }, 400, origin);
      }

      const idempotencyKey = `ops_msg_${messageId}`;
      const existingLedger = await readLedgerEntry({
        projectId: env.FIREBASE_PROJECT_ID,
        accessToken: googleToken,
        idempotencyKey,
      });
      if (existingLedger.found) {
        await updateFirestoreMessageAiFields({
          projectId: env.FIREBASE_PROJECT_ID,
          token: googleToken,
          messageId,
          fields: {
            ai_status: "logged",
            ai_sheet_ref: {
              sheet: existingLedger.sheet ?? "",
              rowNumbers: existingLedger.rowNumbers ?? [],
              idempotencyKey,
            },
            ai_error: null,
            ai_updated_at: new Date(),
          },
        });
        return json({ ok: true, status: "logged", idempotent: true }, 200, origin);
      }

      const validation = validateExtractionForSheet(body.extraction);
      if (!validation.valid) {
        return json({ error: validation.reason }, 400, origin);
      }

      const writeResult = await writeTransactionToSheet({
        accessToken: googleToken,
        spreadsheetId: env.GOOGLE_SPREADSHEET_ID,
        idempotencyKey,
        extraction: body.extraction,
      });
      if (!writeResult.written) {
        return json({ error: writeResult.needsReviewReason }, 400, origin);
      }

      await writeLedgerEntry({
        projectId: env.FIREBASE_PROJECT_ID,
        accessToken: googleToken,
        idempotencyKey,
        messageId,
        status: "written",
        sheet: writeResult.sheet,
        rowNumbers: writeResult.rowNumbers,
      });

      await updateFirestoreMessageAiFields({
        projectId: env.FIREBASE_PROJECT_ID,
        token: googleToken,
        messageId,
        fields: {
          ai_status: "logged",
          ai_category: body.extraction.category,
          ai_summary: body.extraction.summary,
          ai_extracted: body.extraction,
          ai_sheet_ref: {
            sheet: writeResult.sheet,
            rowNumbers: writeResult.rowNumbers,
            idempotencyKey,
          },
          ai_error: null,
          ai_updated_at: new Date(),
        },
      });
      return json({ ok: true, status: "logged", sheetRef: writeResult }, 200, origin);
    }

    return json({ error: "Not found" }, 404, origin);
  },
};
