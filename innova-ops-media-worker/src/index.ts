export interface Env {
  FIREBASE_PROJECT_ID: string;
  SUPABASE_BUCKET: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
}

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

function base64UrlToUint8Array(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64u.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function verifyFirebaseToken(token: string, projectId: string): Promise<{ uid: string }> {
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

  return { uid: payload.sub };
}

async function verifyActiveStaff(token: string, uid: string, projectId: string): Promise<void> {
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
    try {
      const verified = await verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID);
      uid = verified.uid;
      await verifyActiveStaff(token, uid, env.FIREBASE_PROJECT_ID);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Unauthorized" }, 403, origin);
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
      if (!key.startsWith("ops-media/")) {
        return json({ error: "Invalid media key" }, 400, origin);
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
          "Cache-Control": "private, max-age=3600",
          ...corsHeaders(origin),
        },
      });
    }

    return json({ error: "Not found" }, 404, origin);
  },
};
