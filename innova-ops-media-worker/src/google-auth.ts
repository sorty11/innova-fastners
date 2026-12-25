type ServiceAccountCredentials = {
  client_email: string;
  private_key: string;
};

let cachedToken: { token: string; expiresAtMs: number; scopeKey: string } | null = null;

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(normalized);
  const buf = new ArrayBuffer(binary.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    view[i] = binary.charCodeAt(i);
  }
  return buf;
}

export async function createServiceAccountJwt(params: {
  clientEmail: string;
  privateKeyPem: string;
  scopes: string[];
  nowSeconds?: number;
}): Promise<string> {
  const iat = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = iat + 3600;

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: params.clientEmail,
      scope: params.scopes.join(" "),
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp,
    }),
  );

  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(params.privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );

  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function getGoogleAccessToken(
  serviceAccountJson: string,
  scopes: string[],
): Promise<string> {
  const scopeKey = scopes.slice().sort().join(" ");
  if (cachedToken && cachedToken.scopeKey === scopeKey && cachedToken.expiresAtMs > Date.now() + 60_000) {
    return cachedToken.token;
  }

  const trimmed = serviceAccountJson.trim();
  if (!trimmed.startsWith("{")) {
    throw new Error(
      "INVALID_SERVICE_ACCOUNT_SECRET: GOOGLE_SERVICE_ACCOUNT_JSON must be a JSON object (paste the downloaded .json key file contents, not a CLI command).",
    );
  }

  let creds: ServiceAccountCredentials;
  try {
    creds = JSON.parse(trimmed) as ServiceAccountCredentials;
  } catch {
    throw new Error(
      "INVALID_SERVICE_ACCOUNT_SECRET: GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON.",
    );
  }
  if (!creds.client_email || !creds.private_key) {
    throw new Error(
      "INVALID_SERVICE_ACCOUNT_SECRET: GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key.",
    );
  }

  const assertion = await createServiceAccountJwt({
    clientEmail: creds.client_email,
    privateKeyPem: creds.private_key,
    scopes,
  });

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`GOOGLE_OAUTH_FAILED (${res.status}): ${rawText.slice(0, 200)}`);
  }

  let data: { access_token?: string; expires_in?: number };
  try {
    data = JSON.parse(rawText) as { access_token?: string; expires_in?: number };
  } catch {
    throw new Error("GOOGLE_OAUTH_FAILED: OAuth endpoint returned non-JSON response.");
  }
  if (!data.access_token) {
    throw new Error("GOOGLE_OAUTH_FAILED: OAuth response missing access_token.");
  }

  cachedToken = {
    token: data.access_token,
    expiresAtMs: Date.now() + (data.expires_in ?? 3600) * 1000,
    scopeKey,
  };

  return data.access_token;
}
