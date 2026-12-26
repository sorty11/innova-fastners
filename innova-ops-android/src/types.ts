import type { Timestamp } from "firebase/firestore";
import type { StaffProfile } from "./lib/chat";

export type FirebaseChatMessage = {
  id: string;
  sender_id: string;
  sender_name: string;
  sender_role: "owner" | "staff";
  conversation_staff_id?: string | null;
  recipient_id?: string | null;
  message_type: "text" | "image" | "document" | "voice";
  body: string | null;
  attachment_key?: string | null;
  attachment_url: string | null;
  attachment_name: string | null;
  attachment_size: number | null;
  voice_duration_ms: number | null;
  created_at: Timestamp | null;
  ai_status?: "idle" | "processing" | "logged" | "needs_review" | "ignored" | "failed" | null;
  ai_transcript?: string | null;
  raw_transcript?: string | null;
  normalized_transcript?: string | null;
  transcript_status?: "completed" | "failed" | null;
  transcript_language?: string | null;
  transcript_confidence?: number | null;
  transcript_error?: string | null;
  ai_category?: string | null;
  ai_summary?: string | null;
  ai_extracted?: Record<string, unknown> | null;
  ai_error?: string | null;
  pending_fields?: string[] | null;
  clarification_question?: string | null;
  ledger_status?: "not_saved" | "saved" | "pending_info" | "conflict" | "failed" | null;
  sheets_sync_status?: "not_synced" | "synced" | "pending_info" | "failed" | "skipped" | null;
  alert_level?: "none" | "info" | "warning" | "red" | null;
  alert_type?: string | null;
  alert_reason?: string | null;
};

export type PendingStaffRequest = StaffProfile & {
  approval_status?: string;
  phone_number?: string;
  created_at?: Timestamp | null;
};

export type StaffNavTab = "home" | "chat" | "profile";

export type OwnerNavTab =
  | "overview"
  | "conversations"
  | "staff"
  | "ai"
  | "reports"
  | "settings";

export type ThemeMode = "light" | "dark";

export type OwnerNotification = {
  id: string;
  messageId: string;
  status: "logged" | "needs_review" | "failed";
  title: string;
  category: string;
  summary: string;
  amount: number | null;
  senderName: string;
  createdAtMs: number;
  read: boolean;
};

export function formatTime(ts: Timestamp | null): string {
  if (!ts) return "";
  try {
    return ts.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function formatShortDate(ts: Timestamp | null | undefined): string {
  if (!ts) return "—";
  try {
    return ts.toDate().toLocaleDateString([], { day: "2-digit", month: "short", year: "numeric" });
  } catch {
    return "—";
  }
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "0:00";
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, "0")}`;
}
