export const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export type MediaAuthMessage = {
  attachmentKey: string | null;
  conversationStaffId: string | null;
  createdAtMs: number | null;
};

export function authorizeMediaAccess(params: {
  role: "owner" | "staff";
  uid: string;
  requestedKey: string;
  message: MediaAuthMessage | null;
  nowMs?: number;
}): { allowed: true } | { allowed: false; status: 403 | 404; error: string } {
  const { role, uid, requestedKey, message } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (!message) {
    return { allowed: false, status: 404, error: "Message not found." };
  }
  if (!message.attachmentKey || message.attachmentKey !== requestedKey) {
    return { allowed: false, status: 403, error: "Attachment does not belong to this message." };
  }

  // Owners have permanent access to all media.
  if (role === "owner") {
    return { allowed: true };
  }

  // Staff can only access media in their own private conversation within 24h of server creation time.
  if (!message.conversationStaffId || message.conversationStaffId !== uid) {
    return { allowed: false, status: 403, error: "Forbidden: private conversation media." };
  }
  if (message.createdAtMs === null || !Number.isFinite(message.createdAtMs)) {
    return { allowed: false, status: 403, error: "Forbidden: missing server creation timestamp." };
  }
  if (nowMs - message.createdAtMs >= TWENTY_FOUR_HOURS_MS) {
    return { allowed: false, status: 403, error: "Expired: staff media is only visible for 24 hours." };
  }

  return { allowed: true };
}
