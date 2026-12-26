export interface AiEnv {
  FIREBASE_PROJECT_ID: string;
  SUPABASE_BUCKET: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  GEMINI_API_KEY?: string;
  GOOGLE_SPREADSHEET_ID?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  ALERT_LARGE_TX_THRESHOLD?: string;
  ALERT_SALARY_THRESHOLD?: string;
  ALERT_MAX_RATE?: string;
}

export type AiCategory =
  | "Expense"
  | "Sales"
  | "PAYMENT_RECEIVED"
  | "Purchase"
  | "SALARY"
  | "Present Sheet"
  | "TOOLING"
  | "general_chat";

export type AiExtractionResult = {
  category: AiCategory;
  transcript: string | null;
  summary: string;
  confidence: number;
  missing_or_uncertain_fields: string[];
  has_multiple_transactions?: boolean;
  is_correction_or_negation?: boolean;
  extracted: Record<string, unknown>;
};

export type VoiceTranscriptionResult = {
  transcript: string;
  language: "hi" | "mr" | "en" | "hinglish" | "mixed";
  confidence: number;
  uncertain_segments: string[];
};

const TRANSCRIPTION_PROMPT = `You are a speech-to-text transcriber for Innova Fasteners (Latur, Maharashtra, India).
Supported languages: Hindi (Devanagari), Marathi (Devanagari & Roman), English, Hinglish (Roman Hindi/Marathi mixed with English), and natural code-switching between them.
Workers may speak informally with rural/regional accents, pauses, repetitions, fast/slow speech, low volume, or factory machine noise.

Contextual factory & business vocabulary:
HEADER 1-7, HEADER 1 SDS, ROLLING 1-6, ROLLING 1 SDS, POINTING MACHINE, 1st/first punch, 2nd/second punch, casing, pin, die, die pin, cutter, wire die, finger, rolling die, SDS point die, badla/badli/badal diya/बदलला/बदलली, repair/रिपेअर, adjust/setting, BOX, KGS, MTS, drywall screws, gypsum, wire, tooling, payment, udhaar, advance, kharch, bhada, hamli, chai nashta, diesel, transport, salary, present, absent, half day, cash, bank, UPI.
Common Indian marketplaces, brands & payment apps: Blinkit (do NOT confuse "Blinkit order" with "blanket order"), Zepto, Swiggy Instamart, Zomato, BigBasket, Amazon, Flipkart, Meesho, IndiaMART, PhonePe, Paytm, GPay, Fevicol, Taparia, Bosch, Hilti, Tata, Jindal.

Rules:
- Transcribe the EXACT spoken words faithfully in the speaker's natural language/script — preserve original meaning, numbers, currency, dates, names, machine numbers, quantities, units, and remarks/reasons.
- NEVER silently rewrite or "correct" a word in a way that changes names, machine numbers, quantities, dates, amounts, units, or transaction type (e.g., repair vs replace).
- NEVER guess or invent unclear words/numbers in noisy audio. Put any unclear, mumbled, or noisy span in "uncertain_segments".
- Return ONLY valid JSON matching:
{
  "transcript": string,
  "language": "hi" | "mr" | "en" | "hinglish" | "mixed",
  "confidence": number (0.0 to 1.0),
  "uncertain_segments": string[]
}`;

const EXTRACTION_PROMPT = `You are the Innova Fasteners Operations AI assistant (Latur, Maharashtra, India).
Analyze the staff/owner message (in Hindi Devanagari, Marathi Devanagari/Roman, English, Hinglish, or natural mixed code-switching) and return ONLY valid JSON matching this exact schema:
{
  "category": "Expense" | "Sales" | "PAYMENT_RECEIVED" | "Purchase" | "SALARY" | "Present Sheet" | "TOOLING" | "general_chat",
  "transcript": string | null,
  "summary": string,
  "confidence": number (0.0 to 1.0),
  "missing_or_uncertain_fields": string[],
  "has_multiple_transactions": boolean,
  "is_correction_or_negation": boolean,
  "extracted": {
    "date": "YYYY-MM-DD or null",
    "party_name": "string or null",
    "description": "string or null",
    "total_amount": number | null,
    "amount_received": number | null,
    "sale_reference": "string or null",
    "remaining_balance": number | null,
    "payment_mode": "cash | bank | upi | credit | null",
    "fund_source": "string or null",
    "fund_amount": number | null,
    "items": [{ "name": string, "qty": number | null, "unit": string | null, "pricing_basis": "PER_KG | PER_BOX | null", "box_count": number | null, "weight_kg": number | null, "rate": number | null, "amount": number | null }],
    "payments": [{ "amount": number, "mode": string | null, "date": string | null, "sale_ref": "ON_ACCOUNT | null" }],
    "attendance": [{ "staff_name": string, "status": "P" | "A" | "HD" }],
    "tooling_events": [{ "machine": string | null, "tool": string | null, "action": "REPLACED | CHANGED | REPAIRED | ADJUSTED | REMOVED | INSTALLED", "date": "YYYY-MM-DD or null", "tool_serial": string | null, "tool_description": string | null, "notes": string | null }]
  }
}

Rules:
- Normalize spoken/written numbers and units across Hindi, Marathi, English, and Hinglish:
  - "₹500", "500 रुपये", "पाँच सौ", "पाचशे", "500/-" -> 500; "pandrah sau", "पंधराशे" -> 1500; "paanch hazaar", "पाच हजार" -> 5000.
  - "2 box", "दो बॉक्स", "दोन बॉक्स" -> box_count: 2; "50 kg", "50 किलो" -> weight_kg: 50; "ek..saat", "एक..सात", "पहिला/दुसरा/तिसरा" -> 1..7.
- REMARKS & DESCRIPTIONS: Preserve ALL meaningful worker context (expense reason, machine/department, product/material description, payment method/fund source, advance/balance/pending note, repair vs replacement reason, serials, dates, references) in "description" and/or "notes". Never discard useful remarks just because they are optional.
- Customer payment receipts ("Received ₹500 from Ramesh in cash", "Ramesh ne 500 rupaye cash diye", "Ramesh se paanch sau rupaye mile", "Received 500 from customer, remaining amount is pending") MUST be classified as "PAYMENT_RECEIVED", NEVER "Sales".
  - Set "amount_received" and "payment_mode".
  - Set "party_name" ONLY if the customer's name is explicitly stated (otherwise null; never invent a name).
  - Set "sale_reference" ONLY if an invoice/sale reference is explicitly stated (otherwise null).
  - Set "remaining_balance" ONLY if an exact numeric balance is stated (otherwise null).
- Recognize credit sales ("udhaar", "credit", "payment kal milega") with empty payments[] or payment_mode: "credit".
- Never guess or invent missing amounts, quantities, dates, fund sources, or party names. Put any missing/ambiguous required field in "missing_or_uncertain_fields".
- If the message corrects or negates a previous entry ("galti se", "cancel", "nahi", "wrong"), set "is_correction_or_negation": true.
- If the message contains multiple distinct transactions (e.g. an expense AND a sale), set "has_multiple_transactions": true.
- For Expense entries:
  - Outgoing expense: set "description" and "total_amount" (and "fund_source" ONLY if explicitly stated, preserving exact custom labels like TEST, CASH, BANK, UPI, or person names; leave "fund_amount" null). Do NOT put optional fields ("payment_mode", "fund_source") in "missing_or_uncertain_fields" for outgoing expenses.
  - Incoming fund/top-up added to cash/petty cash: set "fund_source" and "fund_amount" (leave "total_amount" null unless there is also an outgoing expense).
- Keep "payment_mode" separate from "fund_source".
- Support multiple items and multiple payments in a single Purchase or Sales message.
- For TOOLING messages (machine tool-change / replacement matrix):
  - Valid machines (exact list): HEADER 1, HEADER 2, HEADER 3, HEADER 4, HEADER 5, HEADER 6, HEADER 7, HEADER 1 SDS, ROLLING 1, ROLLING 2, ROLLING 3, ROLLING 4, ROLLING 5, ROLLING 6, ROLLING 1 SDS, POINTING MACHINE.
  - Valid tool categories (exact list): 2ND PUNCH, SECOND PUNCH CASING, FIRST PUNCH, FIRST PUNCH PIN, FIRST PUNCH CASING, DIE, DIE PIN, CUTTER, WIRE DIE, FINGER, ROLLING DIE, SDS POINT DIE.
  - Emit one object per event in "tooling_events" with exact "machine", "tool", "action", and "date" (YYYY-MM-DD).
  - Supported actions: REPLACED, CHANGED, REPAIRED, ADJUSTED, REMOVED, INSTALLED.
  - Optional: "tool_serial" and "tool_description" ONLY if explicitly stated. Never invent serial numbers, reasons, or tool details.
  - Examples:
    - "Header 1 ka 2nd punch change hua" -> { "machine": "HEADER 1", "tool": "2ND PUNCH", "action": "REPLACED" }
    - "Aaj rolling machine number teen ka die change hua." -> { "machine": "ROLLING 3", "tool": "DIE", "action": "REPLACED" }
    - "आज तीन नंबर रोलिंग मशीनचा डाय बदलला." -> { "machine": "ROLLING 3", "tool": "DIE", "action": "REPLACED" }
    - "दुसऱ्या हेडरचा पंच बदलला." -> { "machine": "HEADER 2", "tool": "punch", "action": "REPLACED" } (ambiguous punch -> missing_or_uncertain_fields: ["tool"])
    - "Machine ka punch repair kiya, replace nahi kiya." -> { "machine": null, "tool": "punch", "action": "REPAIRED" } (do NOT set is_correction_or_negation=true just because of "replace nahi kiya" — capture action="REPAIRED" and ask for missing machine/punch)
    - "Rolling 3 ka die repair hua" -> { "machine": "ROLLING 3", "tool": "DIE", "action": "REPAIRED" }
    - "Header 2 ka first punch adjust kiya" -> { "machine": "HEADER 2", "tool": "FIRST PUNCH", "action": "ADJUSTED" }
    - "Punch change hua" -> leave machine/tool null and add to "missing_or_uncertain_fields".
  - NEVER guess an unclear machine or generic tool (e.g., "punch" without 1st/2nd, or "casing" without specifying which casing). Leave it null and add to "missing_or_uncertain_fields".
- Transaction direction & category rules (CRITICAL):
  - Money paid/spent by the company = "Expense" (routine/marketplace/vendor) or "Purchase" (factory inventory/raw material).
  - Consumer/quick-commerce marketplace orders (Blinkit, Zepto, Swiggy Instamart, Zomato, BigBasket) are ALWAYS "Expense" (direction: OUTGOING) unless explicitly stating raw material/inventory procurement or an incoming refund/payout.
  - NEVER classify "Blinkit order 315 rupaye" as "Sales" merely because it contains the word "order".
  - Money received from a customer ("Customer se 315 mile") = "PAYMENT_RECEIVED" (direction: INCOMING).
  - Goods sold to a customer ("Customer ko 315 ka maal diya") = "Sales".
  - Factory raw material / inventory procurement ("Factory ke liye raw material 5000 ka kharida") = "Purchase" (direction: OUTGOING).
  - Supplier/vendor payment ("Supplier ko 5000 diye") = "Expense" (direction: OUTGOING), NEVER "PAYMENT_RECEIVED".
- Do NOT confuse quick-commerce brand "Blinkit" with "blanket" when marketplace/order context is clear, and NEVER globally guess "Blinkit" if the speaker genuinely meant a physical blanket.
- Classify casual greetings or non-business chatter as "general_chat".`;

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const GEMINI_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_FALLBACK_MODELS = ["gemini-flash-latest", "gemini-3-flash-preview"] as const;
export const MAX_ATTEMPTS_PER_MODEL = 3;
export const TRANSIENT_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal: string | null, capMs = 5000): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(secs * 1000, capMs);
  }
  return null;
}

async function callGeminiJsonWithFallback<T>(params: {
  apiKey: string;
  parts: Array<Record<string, unknown>>;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  baseDelayMs?: number;
  timeoutMs?: number;
}): Promise<T> {
  const fetchImpl = params.fetchFn ?? fetch;
  const sleepImpl = params.sleepFn ?? defaultSleep;
  const baseDelayMs = params.baseDelayMs ?? 400;
  const timeoutMs = params.timeoutMs ?? 15000;

  const requestBody = JSON.stringify({
    contents: [{ role: "user", parts: params.parts }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
    },
  });

  const modelsToTry = [GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS];
  let lastError: Error = new Error("Gemini API unavailable.");

  for (const model of modelsToTry) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_MODEL; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: requestBody,
            signal: controller.signal,
          },
        );
        clearTimeout(timer);

        if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!rawText) throw new Error(`Gemini (${model}) returned an empty response.`);
          return JSON.parse(rawText) as T;
        }

        const errText = await res.text().catch(() => "");
        lastError = new Error(`Gemini API error (${res.status}) on ${model}: ${errText.slice(0, 200)}`);

        if (res.status === 400 || res.status === 401 || res.status === 403) {
          throw lastError;
        }

        if (res.status === 404) {
          break;
        }

        if (TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < MAX_ATTEMPTS_PER_MODEL) {
          const retryAfter = parseRetryAfterMs(res.headers.get("Retry-After"));
          const backoff = baseDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 150);
          await sleepImpl(retryAfter ?? Math.min(backoff, 5000));
          continue;
        }

        break;
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof Error && /Gemini API error \((400|401|403)\)/.test(err.message)) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error("Network/timeout calling Gemini API.");
        if (attempt < MAX_ATTEMPTS_PER_MODEL) {
          const backoff = baseDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 150);
          await sleepImpl(Math.min(backoff, 5000));
          continue;
        }
      }
    }
  }

  throw lastError;
}

export async function transcribeVoiceAudio(params: {
  apiKey: string;
  mediaBytes: ArrayBuffer;
  mediaMime: string;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  baseDelayMs?: number;
  timeoutMs?: number;
}): Promise<VoiceTranscriptionResult> {
  return callGeminiJsonWithFallback<VoiceTranscriptionResult>({
    apiKey: params.apiKey,
    parts: [
      { text: TRANSCRIPTION_PROMPT },
      {
        inlineData: {
          mimeType: params.mediaMime,
          data: arrayBufferToBase64(params.mediaBytes),
        },
      },
    ],
    fetchFn: params.fetchFn,
    sleepFn: params.sleepFn,
    baseDelayMs: params.baseDelayMs,
    timeoutMs: params.timeoutMs,
  });
}

export async function callGemini25Flash(params: {
  apiKey: string;
  text: string | null;
  mediaBytes?: ArrayBuffer | null;
  mediaMime?: string | null;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  baseDelayMs?: number;
  timeoutMs?: number;
}): Promise<AiExtractionResult> {
  const todayIst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const parts: Array<Record<string, unknown>> = [
    { text: EXTRACTION_PROMPT },
    {
      text: `Current date in Asia/Kolkata (IST): ${todayIst}. Resolve relative dates like "aaj"/"today" to ${todayIst}.`,
    },
  ];
  if (params.text) {
    parts.push({ text: `Staff message text:\n${params.text}` });
  }
  if (params.mediaBytes && params.mediaMime) {
    parts.push({
      inlineData: {
        mimeType: params.mediaMime,
        data: arrayBufferToBase64(params.mediaBytes),
      },
    });
  }

  return callGeminiJsonWithFallback<AiExtractionResult>({
    apiKey: params.apiKey,
    parts,
    fetchFn: params.fetchFn,
    sleepFn: params.sleepFn,
    baseDelayMs: params.baseDelayMs,
    timeoutMs: params.timeoutMs,
  });
}

export function encodeFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(encodeFirestoreValue) } };
  if (typeof val === "object") {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      fields[k] = encodeFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export type FirestoreMessageSnapshot = {
  updateTime: string;
  aiStatus: string | null;
  aiUpdatedAtMs: number | null;
  body: string | null;
  attachmentKey: string | null;
  messageType: string | null;
  senderRole: string | null;
  recipientId: string | null;
  aiTranscript: string | null;
  transcriptStatus: string | null;
  transcriptUncertainSpans: string[];
};

export type LockResult =
  | { acquired: true; message: FirestoreMessageSnapshot }
  | { acquired: false; reason: "not_found" | "already_logged" | "already_ignored" | "processing" | "concurrent_lock" };

export const STALE_LOCK_MS = 120_000;

export async function acquireAiProcessingLock(params: {
  projectId: string;
  accessToken: string;
  messageId: string;
  nowMs?: number;
  staleAfterMs?: number;
  fetchFn?: typeof fetch;
}): Promise<LockResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const nowMs = params.nowMs ?? Date.now();
  const staleAfterMs = params.staleAfterMs ?? STALE_LOCK_MS;
  const docName = `projects/${params.projectId}/databases/(default)/documents/ops_messages/${params.messageId}`;
  const docUrl = `https://firestore.googleapis.com/v1/${docName}`;

  const getRes = await fetchImpl(docUrl, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (getRes.status === 404) {
    return { acquired: false, reason: "not_found" };
  }
  if (!getRes.ok) {
    throw new Error(`Firestore read failed (${getRes.status})`);
  }

  const docJson = (await getRes.json()) as {
    updateTime: string;
    fields?: {
      ai_status?: { stringValue?: string };
      ai_updated_at?: { timestampValue?: string; stringValue?: string };
      body?: { stringValue?: string };
      attachment_key?: { stringValue?: string };
      message_type?: { stringValue?: string };
      sender_role?: { stringValue?: string };
      recipient_id?: { stringValue?: string };
      ai_transcript?: { stringValue?: string };
      transcript_status?: { stringValue?: string };
      transcript_uncertain_spans?: { arrayValue?: { values?: Array<{ stringValue?: string }> } };
    };
  };

  const aiStatus = docJson.fields?.ai_status?.stringValue ?? null;
  const updatedStr =
    docJson.fields?.ai_updated_at?.timestampValue ??
    docJson.fields?.ai_updated_at?.stringValue ??
    null;
  const aiUpdatedAtMs = updatedStr ? Date.parse(updatedStr) : null;

  if (aiStatus === "logged") return { acquired: false, reason: "already_logged" };
  if (aiStatus === "ignored") return { acquired: false, reason: "already_ignored" };
  if (
    aiStatus === "processing" &&
    aiUpdatedAtMs !== null &&
    Number.isFinite(aiUpdatedAtMs) &&
    nowMs - aiUpdatedAtMs < staleAfterMs
  ) {
    return { acquired: false, reason: "processing" };
  }

  const commitUrl = `https://firestore.googleapis.com/v1/projects/${params.projectId}/databases/(default)/documents:commit`;
  const commitRes = await fetchImpl(commitUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      writes: [
        {
          currentDocument: { updateTime: docJson.updateTime },
          update: {
            name: docName,
            fields: {
              ai_status: { stringValue: "processing" },
              ai_error: { nullValue: null },
              ai_updated_at: { timestampValue: new Date(nowMs).toISOString() },
            },
          },
          updateMask: { fieldPaths: ["ai_status", "ai_error", "ai_updated_at"] },
        },
      ],
    }),
  });

  if (commitRes.status === 409 || commitRes.status === 400) {
    return { acquired: false, reason: "concurrent_lock" };
  }
  if (!commitRes.ok) {
    const errText = await commitRes.text().catch(() => "");
    throw new Error(`Firestore lock commit failed (${commitRes.status}): ${errText.slice(0, 200)}`);
  }

  return {
    acquired: true,
    message: {
      updateTime: docJson.updateTime,
      aiStatus,
      aiUpdatedAtMs,
      body: docJson.fields?.body?.stringValue ?? null,
      attachmentKey: docJson.fields?.attachment_key?.stringValue ?? null,
      messageType: docJson.fields?.message_type?.stringValue ?? null,
      senderRole: docJson.fields?.sender_role?.stringValue ?? null,
      recipientId: docJson.fields?.recipient_id?.stringValue ?? null,
      aiTranscript: docJson.fields?.ai_transcript?.stringValue ?? null,
      transcriptStatus: docJson.fields?.transcript_status?.stringValue ?? null,
      transcriptUncertainSpans: (docJson.fields?.transcript_uncertain_spans?.arrayValue?.values ?? [])
        .map((v) => v.stringValue ?? "")
        .filter(Boolean),
    },
  };
}

export async function updateFirestoreMessageAiFields(params: {
  projectId: string;
  token: string;
  messageId: string;
  fields: Record<string, unknown>;
}): Promise<void> {
  const fieldNames = Object.keys(params.fields);
  const mask = fieldNames.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join("&");
  const url = `https://firestore.googleapis.com/v1/projects/${params.projectId}/databases/(default)/documents/ops_messages/${params.messageId}?${mask}`;

  const encodedFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params.fields)) {
    encodedFields[k] = encodeFirestoreValue(v);
  }

  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${params.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields: encodedFields }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Firestore update failed (${res.status}): ${errText.slice(0, 200)}`);
  }
}
