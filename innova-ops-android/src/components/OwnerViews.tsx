import { useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  FileText,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Moon,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  UserCheck,
  UserX,
  Users,
} from "lucide-react";
import type { StaffProfile } from "../lib/chat";
import {
  formatShortDate,
  formatTime,
  type FirebaseChatMessage,
  type OwnerNavTab,
  type OwnerNotification,
  type PendingStaffRequest,
  type ThemeMode,
} from "../types";
import {
  BrandLogo,
  EmptyState,
  MetricCard,
  PageHeader,
  StatusBadge,
} from "./ui";
import { hapticLight, hapticSelection } from "../lib/haptics";

export function OwnerSidebar({
  activeTab,
  onSelectTab,
  pendingCount,
  reviewCount,
  profile,
  onRequestSignOut,
}: {
  activeTab: OwnerNavTab;
  onSelectTab: (tab: OwnerNavTab) => void;
  pendingCount: number;
  reviewCount: number;
  profile: StaffProfile;
  onRequestSignOut: () => void;
}) {
  const items: Array<{ id: OwnerNavTab; label: string; icon: typeof LayoutDashboard; badge?: number }> = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "conversations", label: "Conversations", icon: MessageSquare },
    { id: "staff", label: "Staff", icon: Users, badge: pendingCount },
    { id: "ai", label: "AI Operations", icon: Sparkles, badge: reviewCount },
    { id: "reports", label: "Reports", icon: BarChart3 },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  return (
    <aside
      className="hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col border-r"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-default)",
      }}
    >
      <div className="px-4 h-16 flex items-center gap-2.5 border-b" style={{ borderColor: "var(--border-default)" }}>
        <BrandLogo size={34} />
        <div className="min-w-0">
          <p className="text-sm font-semibold tracking-tight truncate" style={{ color: "var(--text-primary)" }}>
            Innova Ops
          </p>
          <p className="text-[11px] truncate" style={{ color: "var(--text-secondary)" }}>
            Operations Console
          </p>
        </div>
      </div>

      <nav className="flex-1 p-3 space-y-1">
        {items.map((item) => {
          const active = activeTab === item.id;
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => {
                if (!active) hapticSelection();
                onSelectTab(item.id);
              }}
              className="w-full h-10 rounded-lg px-3 flex items-center justify-between gap-2 text-sm font-medium tap-press hover:bg-[var(--bg-subtle)]"
              style={{
                backgroundColor: active ? "var(--accent-muted)" : "transparent",
                color: active ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge !== undefined && item.badge > 0 && (
                <span
                  className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-white"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t space-y-2" style={{ borderColor: "var(--border-default)" }}>
        <div className="px-2 py-1">
          <p className="text-xs font-semibold truncate" style={{ color: "var(--text-primary)" }}>
            {profile.full_name}
          </p>
          <p className="text-[11px] truncate" style={{ color: "var(--text-secondary)" }}>
            Owner
          </p>
        </div>
        <button
          type="button"
          onClick={onRequestSignOut}
          className="w-full h-9 rounded-lg px-2.5 flex items-center gap-2 text-xs font-medium hover:bg-[var(--bg-subtle)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign Out
        </button>
      </div>
    </aside>
  );
}

export function OwnerMobileNav({
  activeTab,
  onSelectTab,
  pendingCount,
  reviewCount,
}: {
  activeTab: OwnerNavTab;
  onSelectTab: (tab: OwnerNavTab) => void;
  pendingCount: number;
  reviewCount: number;
}) {
  const items: Array<{ id: OwnerNavTab; label: string; icon: typeof LayoutDashboard; badge?: number }> = [
    { id: "overview", label: "Home", icon: LayoutDashboard },
    { id: "conversations", label: "Chats", icon: MessageSquare },
    { id: "staff", label: "Staff", icon: Users, badge: pendingCount },
    { id: "ai", label: "AI", icon: Sparkles, badge: reviewCount },
    { id: "reports", label: "More", icon: BarChart3 },
  ];

  return (
    <nav
      className="lg:hidden shrink-0 border-t px-1.5 pt-1.5 pb-[max(8px,env(safe-area-inset-bottom))] surface-glass"
      style={{
        borderColor: "var(--border-default)",
      }}
      aria-label="Owner navigation"
    >
      <div className="grid grid-cols-5 gap-1">
        {items.map((item) => {
          const active = activeTab === item.id || (item.id === "reports" && activeTab === "settings");
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => {
                if (!active) hapticSelection();
                onSelectTab(item.id);
              }}
              className="relative h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium tap-press"
              style={{
                backgroundColor: active ? "var(--accent-muted)" : "transparent",
                color: active ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
              {item.badge !== undefined && item.badge > 0 && (
                <span
                  className="absolute top-1.5 right-2.5 h-4 min-w-[16px] px-1 rounded-full text-[9px] font-bold text-white flex items-center justify-center tabular-nums"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

export function OwnerOverviewView({
  staffDirectory,
  pendingRequests,
  messages,
  notifications = [],
  onOpenNotification,
  onNavigate,
}: {
  staffDirectory: StaffProfile[];
  pendingRequests: PendingStaffRequest[];
  messages: FirebaseChatMessage[];
  notifications?: OwnerNotification[];
  onOpenNotification?: () => void;
  onNavigate: (tab: OwnerNavTab) => void;
}) {
  const reviewCount = messages.filter((m) => m.ai_status === "needs_review").length;
  const failedCount = messages.filter((m) => m.ai_status === "failed").length;
  const recent = messages.slice(-6).reverse();

  return (
    <div className="flex-1 overflow-y-auto scroll-region p-4 sm:p-6 space-y-6 max-w-6xl w-full mx-auto anim-fade-up">
      <PageHeader
        title="Operations Overview"
        subtitle="Live counts from Firestore & AI processing pipeline"
      />

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <MetricCard
          label="Active Staff"
          value={staffDirectory.length}
          icon={<Users className="h-4 w-4" />}
          tone="success"
          onClick={() => onNavigate("staff")}
        />
        <MetricCard
          label="Pending Approvals"
          value={pendingRequests.length}
          icon={<Clock className="h-4 w-4" />}
          tone={pendingRequests.length > 0 ? "warning" : "neutral"}
          onClick={() => onNavigate("staff")}
        />
        <MetricCard
          label="Messages Loaded"
          value={messages.length}
          hint="Latest 200"
          icon={<MessageSquare className="h-4 w-4" />}
          onClick={() => onNavigate("conversations")}
        />
        <MetricCard
          label="Information Required"
          value={reviewCount}
          icon={<Sparkles className="h-4 w-4" />}
          tone={reviewCount > 0 ? "warning" : "neutral"}
          onClick={() => onNavigate("ai")}
        />
        <MetricCard
          label="Processing Failures"
          value={failedCount}
          icon={<AlertTriangle className="h-4 w-4" />}
          tone={failedCount > 0 ? "error" : "neutral"}
          onClick={() => onNavigate("ai")}
        />
      </div>

      {notifications.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
              Notifications
            </h2>
            <button
              type="button"
              onClick={() => onOpenNotification?.()}
              className="text-xs font-medium"
              style={{ color: "var(--accent)" }}
            >
              Open AI Activity
            </button>
          </div>
          <div
            className="rounded-xl border overflow-hidden divide-y"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-default)",
            }}
          >
            {notifications.slice(0, 5).map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => onOpenNotification?.()}
                className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border-default)" }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                      {n.title}
                    </span>
                    <StatusBadge
                      variant={
                        n.status === "logged"
                          ? "success"
                          : n.status === "failed"
                            ? "error"
                            : "warning"
                      }
                    >
                      {n.category}
                    </StatusBadge>
                  </div>
                  <p className="text-xs mt-0.5 truncate" style={{ color: "var(--text-secondary)" }}>
                    {n.summary}
                    {n.amount !== null ? ` • ₹${n.amount}` : ""} • {n.senderName}
                  </p>
                </div>
                <span className="text-[11px] tabular-nums shrink-0" style={{ color: "var(--text-muted)" }}>
                  {new Date(n.createdAtMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
            Recent Activity
          </h2>
          <button
            type="button"
            onClick={() => onNavigate("conversations")}
            className="text-xs font-medium inline-flex items-center gap-0.5"
            style={{ color: "var(--accent)" }}
          >
            Open Conversations <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          className="rounded-xl border overflow-hidden divide-y"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
          }}
        >
          {recent.length === 0 ? (
            <EmptyState
              icon={<MessageSquare className="h-5 w-5" />}
              title="No activity yet"
              description="Incoming staff messages and AI processing updates will appear here."
            />
          ) : (
            recent.map((msg) => (
              <div
                key={msg.id}
                className="px-4 py-3 flex items-center justify-between gap-3"
                style={{ borderColor: "var(--border-default)" }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                      {msg.sender_name}
                    </span>
                    <StatusBadge
                      variant={
                        msg.ai_status === "logged"
                          ? "success"
                          : msg.ai_status === "needs_review"
                            ? "warning"
                            : msg.ai_status === "failed"
                              ? "error"
                              : "neutral"
                      }
                    >
                      {msg.ai_status ? msg.ai_status.replace("_", " ") : msg.message_type}
                    </StatusBadge>
                  </div>
                  <p className="text-xs mt-0.5 truncate" style={{ color: "var(--text-secondary)" }}>
                    {msg.body || msg.ai_transcript || msg.attachment_name || msg.message_type}
                  </p>
                </div>
                <span className="text-[11px] tabular-nums shrink-0" style={{ color: "var(--text-muted)" }}>
                  {formatTime(msg.created_at)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

export function OwnerStaffView({
  pendingRequests,
  allStaffProfiles,
  processingRequestId,
  releasingStaffId,
  onApprove,
  onReject,
  onRequestReleasePhone,
}: {
  pendingRequests: PendingStaffRequest[];
  allStaffProfiles: PendingStaffRequest[];
  processingRequestId: string | null;
  releasingStaffId: string | null;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onRequestReleasePhone: (staff: PendingStaffRequest) => void;
}) {
  const [subTab, setSubTab] = useState<"pending" | "directory">(
    pendingRequests.length > 0 ? "pending" : "directory",
  );

  return (
    <div className="flex-1 overflow-y-auto scroll-region p-4 sm:p-6 space-y-5 max-w-5xl w-full mx-auto anim-fade-up">
      <PageHeader
        title="Staff Management"
        subtitle="Approve pending registrations and manage device phone locks"
      />

      <div
        className="inline-flex rounded-xl border p-1 gap-1"
        style={{
          backgroundColor: "var(--bg-subtle)",
          borderColor: "var(--border-default)",
        }}
      >
        <button
          type="button"
          onClick={() => {
            if (subTab !== "pending") hapticSelection();
            setSubTab("pending");
          }}
          className="h-9 px-3.5 rounded-lg text-xs font-medium tabular-nums tap-press"
          style={{
            backgroundColor: subTab === "pending" ? "var(--bg-surface)" : "transparent",
            color: subTab === "pending" ? "var(--text-primary)" : "var(--text-secondary)",
            boxShadow: subTab === "pending" ? "var(--shadow-xs)" : "none",
          }}
        >
          Pending Requests ({pendingRequests.length})
        </button>
        <button
          type="button"
          onClick={() => {
            if (subTab !== "directory") hapticSelection();
            setSubTab("directory");
          }}
          className="h-9 px-3.5 rounded-lg text-xs font-medium tabular-nums tap-press"
          style={{
            backgroundColor: subTab === "directory" ? "var(--bg-surface)" : "transparent",
            color: subTab === "directory" ? "var(--text-primary)" : "var(--text-secondary)",
            boxShadow: subTab === "directory" ? "var(--shadow-xs)" : "none",
          }}
        >
          Directory ({allStaffProfiles.length})
        </button>
      </div>

      {subTab === "pending" ? (
        pendingRequests.length === 0 ? (
          <div
            className="rounded-xl border"
            style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-default)" }}
          >
            <EmptyState
              icon={<CheckCircle2 className="h-5 w-5" />}
              title="No pending requests"
              description="New staff phone registrations will appear here automatically."
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {pendingRequests.map((req) => (
              <div
                key={req.id}
                className="rounded-xl border p-4 space-y-4"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-default)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate" style={{ color: "var(--text-primary)" }}>
                      {req.full_name}
                    </p>
                    <p className="text-xs tabular-nums mt-0.5" style={{ color: "var(--text-secondary)" }}>
                      {req.phone_number || req.email || "—"}
                    </p>
                    <p className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>
                      Requested {formatShortDate(req.created_at)}
                    </p>
                  </div>
                  <StatusBadge variant="warning" dot>
                    Pending
                  </StatusBadge>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={processingRequestId === req.id}
                    onClick={() => {
                      hapticLight();
                      onApprove(req.id);
                    }}
                    className="flex-1 h-10 rounded-lg text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50 tap-press"
                    style={{ backgroundColor: "#16a34a" }}
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={processingRequestId === req.id}
                    onClick={() => {
                      hapticLight();
                      onReject(req.id);
                    }}
                    className="flex-1 h-10 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 tap-press"
                    style={{
                      backgroundColor: "var(--error-bg)",
                      borderColor: "var(--error-border)",
                      color: "var(--error-text)",
                    }}
                  >
                    <UserX className="h-3.5 w-3.5" />
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : allStaffProfiles.length === 0 ? (
        <div
          className="rounded-xl border"
          style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-default)" }}
        >
          <EmptyState
            icon={<Users className="h-5 w-5" />}
            title="No staff accounts"
            description="Approved, pending, rejected, and released staff profiles appear here."
          />
        </div>
      ) : (
        <div
          className="rounded-xl border overflow-hidden divide-y"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
          }}
        >
          {allStaffProfiles.map((staff) => (
            <div
              key={staff.id}
              className="p-4 flex flex-wrap items-center justify-between gap-3"
              style={{ borderColor: "var(--border-default)" }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                    {staff.full_name}
                  </p>
                  <StatusBadge
                    variant={
                      staff.is_active && staff.approval_status === "approved"
                        ? "success"
                        : staff.approval_status === "pending"
                          ? "warning"
                          : "neutral"
                    }
                    dot
                  >
                    {staff.is_active ? "Active" : staff.approval_status || "Inactive"}
                  </StatusBadge>
                </div>
                <p className="text-xs tabular-nums mt-0.5" style={{ color: "var(--text-secondary)" }}>
                  {staff.phone_number || staff.email || "No phone"}
                </p>
              </div>
              {staff.phone_number && staff.approval_status !== "released" && (
                <button
                  type="button"
                  disabled={releasingStaffId === staff.id}
                  onClick={() => {
                    hapticLight();
                    onRequestReleasePhone(staff);
                  }}
                  className="h-9 rounded-lg border px-3 text-xs font-medium disabled:opacity-50 tap-press"
                  style={{
                    backgroundColor: "var(--warning-bg)",
                    borderColor: "var(--warning-border)",
                    color: "var(--warning-text)",
                  }}
                >
                  {releasingStaffId === staff.id ? "Releasing…" : "Release Phone"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function OwnerAiView({
  messages,
  processingReviewId: _processingReviewId,
  onReviewDecision: _onReviewDecision,
  onRetryAi,
}: {
  messages: FirebaseChatMessage[];
  processingReviewId: string | null;
  onReviewDecision: (msg: FirebaseChatMessage, decision: "approve" | "reject") => void;
  onRetryAi: (messageId: string) => void;
}) {
  const [filter, setFilter] = useState<"recorded" | "pending" | "alerts" | "failed">("recorded");

  const recordedItems = messages.filter((m) => m.ai_status === "logged").reverse();
  const pendingItems = messages
    .filter((m) => m.ai_status === "needs_review" && m.alert_level !== "red")
    .reverse();
  const alertItems = messages
    .filter((m) => m.alert_level === "red")
    .reverse();
  const failedItems = messages
    .filter((m) => m.ai_status === "failed" || m.sheets_sync_status === "failed")
    .reverse();

  const shown =
    filter === "recorded"
      ? recordedItems
      : filter === "pending"
        ? pendingItems
        : filter === "alerts"
          ? alertItems
          : failedItems;

  return (
    <div className="flex-1 overflow-y-auto scroll-region p-4 sm:p-6 space-y-5 max-w-5xl w-full mx-auto anim-fade-up">
      <PageHeader
        title="AI Bookkeeping Activity"
        subtitle="Automatic recording by default — owner alerts only for exceptions"
      />

      <div
        className="inline-flex flex-wrap rounded-xl border p-1 gap-1"
        style={{ backgroundColor: "var(--bg-subtle)", borderColor: "var(--border-default)" }}
      >
        <button
          type="button"
          onClick={() => {
            if (filter !== "recorded") hapticSelection();
            setFilter("recorded");
          }}
          className="h-8 px-3 rounded-lg text-xs font-medium tabular-nums tap-press"
          style={{
            backgroundColor: filter === "recorded" ? "var(--bg-surface)" : "transparent",
            color: filter === "recorded" ? "var(--text-primary)" : "var(--text-secondary)",
            boxShadow: filter === "recorded" ? "var(--shadow-xs)" : "none",
          }}
        >
          Recorded ({recordedItems.length})
        </button>
        <button
          type="button"
          onClick={() => {
            if (filter !== "pending") hapticSelection();
            setFilter("pending");
          }}
          className="h-8 px-3 rounded-lg text-xs font-medium tabular-nums tap-press"
          style={{
            backgroundColor: filter === "pending" ? "var(--bg-surface)" : "transparent",
            color: filter === "pending" ? "var(--text-primary)" : "var(--text-secondary)",
            boxShadow: filter === "pending" ? "var(--shadow-xs)" : "none",
          }}
        >
          Pending Info ({pendingItems.length})
        </button>
        <button
          type="button"
          onClick={() => {
            if (filter !== "alerts") hapticSelection();
            setFilter("alerts");
          }}
          className="h-8 px-3 rounded-lg text-xs font-medium tabular-nums tap-press"
          style={{
            backgroundColor: filter === "alerts" ? "var(--bg-surface)" : "transparent",
            color: filter === "alerts"
              ? alertItems.length > 0
                ? "var(--error-text)"
                : "var(--text-primary)"
              : "var(--text-secondary)",
            boxShadow: filter === "alerts" ? "var(--shadow-xs)" : "none",
          }}
        >
          Red Alerts ({alertItems.length})
        </button>
        <button
          type="button"
          onClick={() => {
            if (filter !== "failed") hapticSelection();
            setFilter("failed");
          }}
          className="h-8 px-3 rounded-lg text-xs font-medium tabular-nums tap-press"
          style={{
            backgroundColor: filter === "failed" ? "var(--bg-surface)" : "transparent",
            color: filter === "failed" ? "var(--text-primary)" : "var(--text-secondary)",
            boxShadow: filter === "failed" ? "var(--shadow-xs)" : "none",
          }}
        >
          Failed / Sync ({failedItems.length})
        </button>
      </div>

      {shown.length === 0 ? (
        <div
          className="rounded-xl border"
          style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-default)" }}
        >
          <EmptyState
            icon={<Sparkles className="h-5 w-5" />}
            title={
              filter === "recorded"
                ? "No transactions recorded yet"
                : filter === "pending"
                  ? "No items awaiting staff clarification"
                  : filter === "alerts"
                    ? "No red alerts"
                    : "No failed or unsynced operations"
            }
          />
        </div>
      ) : (
        <div className="space-y-3">
          {shown.map((m) => (
            <div
              key={m.id}
              className="rounded-xl border p-4 space-y-2.5"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: m.alert_level === "red" ? "var(--error-border)" : "var(--border-default)",
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                      {m.sender_name}
                    </span>
                    {m.ai_category && <StatusBadge variant="info">{m.ai_category}</StatusBadge>}
                    {m.alert_level === "red" && (
                      <StatusBadge variant="error" dot>
                        Red Alert
                      </StatusBadge>
                    )}
                    <StatusBadge
                      variant={
                        m.ai_status === "logged"
                          ? "success"
                          : m.ai_status === "needs_review"
                            ? "warning"
                            : m.ai_status === "failed" || m.sheets_sync_status === "failed"
                              ? "error"
                              : "neutral"
                      }
                    >
                      {m.ai_status === "logged"
                        ? m.sheets_sync_status === "synced"
                          ? "Recorded • Synced"
                          : "Recorded"
                        : m.ai_status === "needs_review"
                          ? "Pending Staff Info"
                          : m.sheets_sync_status === "failed"
                            ? "Saved • Sync Failed"
                            : m.ai_status === "failed"
                              ? "Failed"
                              : m.ai_status === "processing"
                                ? "Processing"
                                : m.ai_status}
                    </StatusBadge>
                  </div>
                  <p className="text-xs mt-1.5" style={{ color: "var(--text-primary)" }}>
                    {m.ai_status === "logged"
                      ? `${m.ai_category || "Entry"} recorded — ${m.ai_summary || m.body || m.ai_transcript || ""}`
                      : m.ai_summary || m.body || m.ai_transcript || "Voice/Media message"}
                  </p>
                </div>
                <span className="text-[11px] tabular-nums shrink-0" style={{ color: "var(--text-muted)" }}>
                  {formatTime(m.created_at)}
                </span>
              </div>

              {m.raw_transcript && m.normalized_transcript && m.raw_transcript !== m.normalized_transcript && (
                <div
                  className="text-[11px] rounded-lg border px-3 py-2 space-y-0.5"
                  style={{
                    backgroundColor: "var(--bg-subtle)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <p><strong>Raw:</strong> “{m.raw_transcript}”</p>
                  <p><strong>Normalized:</strong> “{m.normalized_transcript}”</p>
                </div>
              )}

              {(m.alert_reason || m.clarification_question || m.ai_error) && (
                <p
                  className="text-xs rounded-lg border px-3 py-2"
                  style={{
                    backgroundColor:
                      m.alert_level === "red" || m.ai_status === "failed" || m.sheets_sync_status === "failed"
                        ? "var(--error-bg)"
                        : "var(--warning-bg)",
                    borderColor:
                      m.alert_level === "red" || m.ai_status === "failed" || m.sheets_sync_status === "failed"
                        ? "var(--error-border)"
                        : "var(--warning-border)",
                    color:
                      m.alert_level === "red" || m.ai_status === "failed" || m.sheets_sync_status === "failed"
                        ? "var(--error-text)"
                        : "var(--warning-text)",
                  }}
                >
                  {m.alert_level === "red" && m.alert_reason
                    ? m.alert_reason
                    : m.clarification_question || m.ai_error}
                </p>
              )}

              {m.ai_status === "needs_review" && m.pending_fields && m.pending_fields.length > 0 && (
                <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  Pending fields: <strong style={{ color: "var(--text-primary)" }}>{m.pending_fields.join(", ")}</strong>. Saved to ledger; awaiting staff reply.
                </p>
              )}

              {(m.ai_status === "failed" || m.sheets_sync_status === "failed") && (
                <button
                  type="button"
                  onClick={() => {
                    hapticLight();
                    onRetryAi(m.id);
                  }}
                  className="h-9 rounded-lg border px-3 text-xs font-medium inline-flex items-center gap-1.5 tap-press hover:border-[var(--border-strong)]"
                  style={{
                    backgroundColor: "var(--bg-subtle)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {m.sheets_sync_status === "failed" ? "Retry Sheet Sync" : "Retry Processing"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function OwnerReportsView({
  onInspectGoogleSheet,
  onOpenSettings,
}: {
  onInspectGoogleSheet: () => void;
  onOpenSettings: () => void;
}) {
  const reports = [
    { name: "Expenses", desc: "Daily expenses & incoming funds ledger", status: "Active" as const },
    { name: "Sales", desc: "Sales Ledger & Sales Payments tracking", status: "Active" as const },
    { name: "Purchases", desc: "Supplier bills & payment tracking", status: "Active" as const },
    { name: "Salary", desc: "Month & year-qualified salary entries", status: "Active" as const },
    { name: "Attendance", desc: "Present Sheet daily attendance matrix", status: "Active" as const },
    { name: "Tooling", desc: "Machine-wise tooling change matrix", status: "Active" as const },
  ];

  return (
    <div className="flex-1 overflow-y-auto scroll-region p-4 sm:p-6 space-y-5 max-w-5xl w-full mx-auto anim-fade-up">
      <PageHeader
        title="Reports & Ledgers"
        subtitle="Connected Google Sheets operations workbook"
        action={
          <button
            type="button"
            onClick={onOpenSettings}
            className="lg:hidden h-9 rounded-lg border px-3 text-xs font-medium inline-flex items-center gap-1.5"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          >
            <Settings className="h-3.5 w-3.5" />
            Settings
          </button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {reports.map((r) => (
          <div
            key={r.name}
            className="rounded-xl border p-4 space-y-2"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-default)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <FileSpreadsheet className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
              <StatusBadge variant={r.status === "Active" ? "success" : "neutral"}>
                {r.status}
              </StatusBadge>
            </div>
            <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
              {r.name}
            </p>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {r.desc}
            </p>
          </div>
        ))}
      </div>

      <button
        type="button"
        onClick={() => {
          hapticLight();
          onInspectGoogleSheet();
        }}
        className="h-11 rounded-xl border px-4 text-xs font-semibold inline-flex items-center gap-2 tap-press hover:border-[var(--border-strong)]"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          color: "var(--text-primary)",
          boxShadow: "var(--shadow-xs)",
        }}
      >
        <FileText className="h-4 w-4" style={{ color: "var(--accent)" }} />
        Inspect Google Sheet (Read-Only Diagnostic)
      </button>
    </div>
  );
}

export function OwnerSettingsView({
  profile,
  theme,
  onToggleTheme,
  realtimeStatus,
  mediaApiConfigured,
  onRequestSignOut,
}: {
  profile: StaffProfile;
  theme: ThemeMode;
  onToggleTheme: () => void;
  realtimeStatus: "connecting" | "connected" | "offline";
  mediaApiConfigured: boolean;
  onRequestSignOut: () => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto scroll-region p-4 sm:p-6 space-y-5 max-w-3xl w-full mx-auto anim-fade-up">
      <PageHeader title="Settings" subtitle="Account, appearance, and system health" />

      <div
        className="rounded-xl border p-4 space-y-3"
        style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-default)" }}
      >
        <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
          Owner Account
        </p>
        <div className="text-sm space-y-0.5">
          <p className="font-semibold" style={{ color: "var(--text-primary)" }}>
            {profile.full_name}
          </p>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            {profile.email}
          </p>
        </div>
      </div>

      <div
        className="rounded-xl border p-4 space-y-3"
        style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-default)" }}
      >
        <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
          System Status
        </p>
        <div className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span style={{ color: "var(--text-secondary)" }}>Firestore Realtime</span>
            <StatusBadge
              variant={realtimeStatus === "connected" ? "success" : realtimeStatus === "offline" ? "error" : "warning"}
              dot
            >
              {realtimeStatus}
            </StatusBadge>
          </div>
          <div className="flex items-center justify-between">
            <span style={{ color: "var(--text-secondary)" }}>Media &amp; AI Worker API</span>
            <StatusBadge variant={mediaApiConfigured ? "success" : "error"} dot>
              {mediaApiConfigured ? "Configured" : "Not configured"}
            </StatusBadge>
          </div>
          <div className="flex items-center justify-between">
            <span style={{ color: "var(--text-secondary)" }}>App Version</span>
            <span className="font-medium tabular-nums" style={{ color: "var(--text-primary)" }}>
              v1.0.1
            </span>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          hapticSelection();
          onToggleTheme();
        }}
        className="w-full rounded-xl border px-4 h-12 flex items-center justify-between text-sm font-medium tap-press hover:border-[var(--border-strong)]"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          color: "var(--text-primary)",
          boxShadow: "var(--shadow-xs)",
        }}
      >
        <span className="inline-flex items-center gap-2.5">
          {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          Appearance
        </span>
        <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
          {theme === "light" ? "Light" : "Dark"}
        </span>
      </button>

      <button
        type="button"
        onClick={() => {
          hapticLight();
          onRequestSignOut();
        }}
        className="w-full h-11 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-2 tap-press"
        style={{
          backgroundColor: "var(--error-bg)",
          borderColor: "var(--error-border)",
          color: "var(--error-text)",
        }}
      >
        <LogOut className="h-4 w-4" />
        Sign Out
      </button>
    </div>
  );
}
