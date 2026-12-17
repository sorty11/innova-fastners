export const OPS_CHAT_CHANNEL_SLUG = "innova-ops-main";
export const OPS_CHAT_BUCKET = "ops-chat-media";
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export const ALLOWED_DOCUMENT_MIMES = new Set([
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

export const ALLOWED_VOICE_MIMES = new Set([
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/aac",
]);

export const ALL_ALLOWED_MIMES = new Set([
  ...ALLOWED_IMAGE_MIMES,
  ...ALLOWED_DOCUMENT_MIMES,
  ...ALLOWED_VOICE_MIMES,
]);

export type StaffProfile = {
  id: string;
  email: string;
  full_name: string;
  role: "owner" | "staff";
  is_active: boolean;
};

export type OpsChatChannel = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
};

export type OpsChatMessage = {
  id: string;
  channel_id: string;
  sender_id: string;
  sender_name: string;
  sender_role: "owner" | "staff";
  message_type: "text" | "image" | "document" | "voice";
  body: string | null;
  attachment_path: string | null;
  attachment_name: string | null;
  attachment_mime: string | null;
  attachment_size: number | null;
  voice_duration_ms: number | null;
  delivery_status: string;
  ai_status: string;
  created_at: string;
};

export function normalizeMimeType(mime: string): string {
  return mime.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function validateAttachment(input: {
  name: string;
  mime: string;
  size: number;
}): { ok: true; kind: "image" | "document" | "voice"; normalizedMime: string } | { ok: false; error: string } {
  const normalizedMime = normalizeMimeType(input.mime);
  if (!normalizedMime || !ALL_ALLOWED_MIMES.has(normalizedMime)) {
    return {
      ok: false,
      error: `Unsupported file type (${input.mime || "unknown"}).`,
    };
  }
  if (!Number.isFinite(input.size) || input.size <= 0) {
    return { ok: false, error: "File is empty." };
  }
  if (input.size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: "File exceeds the 25 MB limit." };
  }
  if (ALLOWED_IMAGE_MIMES.has(normalizedMime)) return { ok: true, kind: "image", normalizedMime };
  if (ALLOWED_DOCUMENT_MIMES.has(normalizedMime)) return { ok: true, kind: "document", normalizedMime };
  if (ALLOWED_VOICE_MIMES.has(normalizedMime)) return { ok: true, kind: "voice", normalizedMime };
  return { ok: false, error: "Unsupported file type." };
}

export function sanitizeStorageFileName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 100) || "attachment";
}
