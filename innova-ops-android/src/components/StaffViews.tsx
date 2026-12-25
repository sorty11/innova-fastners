import type { FormEvent } from "react";
import {
  ChevronRight,
  HelpCircle,
  Home,
  LoaderCircle,
  Lock,
  LogOut,
  MessageSquare,
  Mic,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
  UserX,
} from "lucide-react";
import type { StaffProfile } from "../lib/chat";
import {
  formatTime,
  type FirebaseChatMessage,
  type PendingStaffRequest,
  type StaffNavTab,
  type ThemeMode,
} from "../types";
import { BrandLogo, ErrorState, StatusBadge } from "./ui";
import { hapticLight, hapticSelection } from "../lib/haptics";

export function SplashLoadingScreen() {
  return (
    <div
      className="h-dvh flex flex-col items-center justify-center gap-3 px-6"
      style={{ backgroundColor: "var(--bg-app)", color: "var(--text-primary)" }}
    >
      <BrandLogo size={48} />
      <div className="flex items-center gap-2 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
        <LoaderCircle className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
        <span>Starting Innova Ops…</span>
      </div>
    </div>
  );
}

export function PendingApprovalScreen({
  pendingProfile,
  onSignOut,
}: {
  pendingProfile: PendingStaffRequest;
  onSignOut: () => void;
}) {
  const isRejected = pendingProfile.approval_status === "rejected";
  const isReleased = pendingProfile.approval_status === "released";
  const blocked = isRejected || isReleased;

  return (
    <div
      className="min-h-dvh flex flex-col justify-center px-5 py-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]"
      style={{ backgroundColor: "var(--bg-app)" }}
    >
      <div
        className="mx-auto w-full max-w-sm rounded-2xl border p-6 text-center space-y-5 anim-fade-up"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          boxShadow: "var(--shadow-sm)",
        }}
      >
        <div
          className="mx-auto h-12 w-12 rounded-2xl border flex items-center justify-center"
          style={{
            backgroundColor: blocked ? "var(--error-bg)" : "var(--accent-muted)",
            borderColor: blocked ? "var(--error-border)" : "rgba(231, 107, 53, 0.25)",
            color: blocked ? "var(--error-text)" : "var(--accent)",
          }}
        >
          {blocked ? <UserX className="h-6 w-6" /> : <LoaderCircle className="h-6 w-6 animate-spin" />}
        </div>

        <div className="space-y-1.5">
          <StatusBadge variant={blocked ? "error" : "warning"} dot>
            {isReleased ? "Device Released" : isRejected ? "Request Rejected" : "Pending Approval"}
          </StatusBadge>
          <h1 className="text-lg font-semibold pt-1" style={{ color: "var(--text-primary)" }}>
            {isReleased
              ? "Account Deactivated"
              : isRejected
                ? "Access Not Approved"
                : "Waiting for Owner Approval"}
          </h1>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {isReleased
              ? "आपका पुराना डिवाइस रिलीज़ कर दिया गया है। कृपया नया रजिस्ट्रेशन करें या मालिक से संपर्क करें।"
              : isRejected
                ? "आपका अनुरोध अस्वीकार कर दिया गया है। कृपया मालिक से संपर्क करें।"
                : "आपका खाता मालिक की मंज़ूरी के लिए लंबित है। मंज़ूरी मिलते ही चैट अपने आप खुल जाएगी।"}
          </p>
        </div>

        <div
          className="rounded-xl border px-4 py-3 text-left text-xs space-y-1"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: "var(--border-default)",
          }}
        >
          <p className="font-semibold" style={{ color: "var(--text-primary)" }}>
            {pendingProfile.full_name}
          </p>
          {(pendingProfile.phone_number || pendingProfile.email) && (
            <p className="tabular-nums" style={{ color: "var(--text-secondary)" }}>
              {pendingProfile.phone_number || pendingProfile.email}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            hapticLight();
            onSignOut();
          }}
          className="w-full h-11 rounded-xl border text-sm font-medium inline-flex items-center justify-center gap-2 tap-press hover:border-[var(--border-strong)]"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
            color: "var(--text-primary)",
          }}
        >
          <LogOut className="h-4 w-4" />
          <span>Sign Out / बाहर निकलें</span>
        </button>
      </div>
    </div>
  );
}

export function AuthScreen({
  authMode,
  setAuthMode,
  fullName,
  setFullName,
  phoneNumber,
  setPhoneNumber,
  email,
  setEmail,
  password,
  setPassword,
  loginLoading,
  authError,
  authNotice,
  onClearFeedback,
  onLogin,
  onSignup,
}: {
  authMode: "login" | "signup";
  setAuthMode: (mode: "login" | "signup") => void;
  fullName: string;
  setFullName: (v: string) => void;
  phoneNumber: string;
  setPhoneNumber: (v: string) => void;
  email: string;
  setEmail: (v: string) => void;
  password: string;
  setPassword: (v: string) => void;
  loginLoading: boolean;
  authError: string;
  authNotice: string;
  onClearFeedback: () => void;
  onLogin: (e: FormEvent) => void;
  onSignup: (e: FormEvent) => void;
}) {
  return (
    <div
      className="min-h-dvh flex flex-col justify-center px-5 py-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]"
      style={{ backgroundColor: "var(--bg-app)" }}
    >
      <div className="mx-auto w-full max-w-sm anim-fade-up">
        <div className="flex items-center gap-3 mb-6">
          <BrandLogo size={44} />
          <div>
            <h1 className="text-xl font-semibold tracking-tight" style={{ color: "var(--text-primary)" }}>
              Innova Ops
            </h1>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Private Staff–Owner Chat
            </p>
          </div>
        </div>

        <div
          className="rounded-2xl border p-6 space-y-5"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: "var(--accent)" }}>
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{authMode === "login" ? "Owner access only" : "Requires owner approval"}</span>
            </div>
            <h2 className="text-base font-semibold" style={{ color: "var(--text-primary)" }}>
              {authMode === "login" ? "Owner Sign In" : "Staff Registration"}
            </h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {authMode === "login"
                ? "Sign in with your owner email and password."
                : "Enter your name and mobile number. No OTP or password needed."}
            </p>
          </div>

          {authError && <ErrorState message={authError} />}

          {authNotice && (
            <div
              className="rounded-xl border px-3.5 py-2.5 text-xs"
              style={{
                backgroundColor: "var(--success-bg)",
                borderColor: "var(--success-border)",
                color: "var(--success-text)",
              }}
            >
              {authNotice}
            </div>
          )}

          {authMode === "login" ? (
            <form onSubmit={onLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--text-primary)" }}>
                  Work Email
                </label>
                <input
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@innovafasteners.com"
                  className="w-full h-11 rounded-xl border px-3.5 text-sm outline-none transition-colors focus:border-[var(--accent)]"
                  style={{
                    backgroundColor: "var(--bg-app)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--text-primary)" }}>
                  Password
                </label>
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full h-11 rounded-xl border px-3.5 text-sm outline-none transition-colors focus:border-[var(--accent)]"
                  style={{
                    backgroundColor: "var(--bg-app)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
              <button
                type="submit"
                disabled={loginLoading}
                onClick={() => hapticLight()}
                className="w-full h-12 rounded-xl text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50 tap-press"
                style={{ backgroundColor: "var(--accent)", boxShadow: "var(--shadow-xs)" }}
              >
                {loginLoading ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    <Lock className="h-4 w-4" />
                    <span>Sign In / लॉग इन करें</span>
                  </>
                )}
              </button>
            </form>
          ) : (
            <form onSubmit={onSignup} className="space-y-4">
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--text-primary)" }}>
                  Full Name / पूरा नाम
                </label>
                <input
                  type="text"
                  autoComplete="name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ramesh Kumar"
                  className="w-full h-11 rounded-xl border px-3.5 text-sm outline-none transition-colors focus:border-[var(--accent)]"
                  style={{
                    backgroundColor: "var(--bg-app)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--text-primary)" }}>
                  Phone Number (+91) / मोबाइल नंबर
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  required
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+91 9876543210"
                  className="w-full h-11 rounded-xl border px-3.5 text-sm tabular-nums outline-none transition-colors focus:border-[var(--accent)]"
                  style={{
                    backgroundColor: "var(--bg-app)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
              <button
                type="submit"
                disabled={loginLoading}
                onClick={() => hapticLight()}
                className="w-full h-12 rounded-xl text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50 tap-press"
                style={{ backgroundColor: "var(--accent)", boxShadow: "var(--shadow-xs)" }}
              >
                {loginLoading ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <span>Create Account / नया खाता बनाएं</span>
                )}
              </button>
            </form>
          )}
        </div>

        <div className="mt-5 text-center">
          <button
            type="button"
            onClick={() => {
              hapticSelection();
              onClearFeedback();
              setAuthMode(authMode === "signup" ? "login" : "signup");
            }}
            className="text-xs underline underline-offset-4 transition-opacity hover:opacity-80 min-h-[36px] px-2"
            style={{ color: "var(--text-secondary)" }}
          >
            {authMode === "signup" ? "Owner Login" : "← Back to Staff Registration"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function StaffHomeView({
  profile,
  realtimeStatus,
  messages,
  onOpenChat,
  onStartVoiceReport,
}: {
  profile: StaffProfile & { phone_number?: string };
  realtimeStatus: "connecting" | "connected" | "offline";
  messages: FirebaseChatMessage[];
  onOpenChat: () => void;
  onStartVoiceReport: () => void;
}) {
  const recent = messages.slice(-3).reverse();
  const statusVariant =
    realtimeStatus === "connected" ? "success" : realtimeStatus === "offline" ? "error" : "warning";
  const statusLabel =
    realtimeStatus === "connected" ? "Connected" : realtimeStatus === "offline" ? "Offline" : "Connecting";

  return (
    <div className="flex-1 overflow-y-auto px-4 py-5 space-y-5 max-w-2xl w-full mx-auto">
      {/* Greeting Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            Welcome back / नमस्ते
          </p>
          <h1 className="text-xl font-semibold tracking-tight truncate" style={{ color: "var(--text-primary)" }}>
            {profile.full_name}
          </h1>
        </div>
        <StatusBadge variant={statusVariant} dot>
          {statusLabel}
        </StatusBadge>
      </div>

      {/* Primary Action Shortcuts */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={onStartVoiceReport}
          className="rounded-2xl p-5 text-left text-white transition-transform active:scale-[0.99]"
          style={{
            backgroundColor: "var(--accent)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <div className="h-11 w-11 rounded-xl bg-white/15 flex items-center justify-center mb-4">
            <Mic className="h-5 w-5" />
          </div>
          <p className="text-base font-semibold">Voice Report</p>
          <p className="text-xs text-white/85 mt-0.5">Speak in Hindi, English or Hinglish</p>
        </button>

        <button
          type="button"
          onClick={onOpenChat}
          className="rounded-2xl border p-5 text-left transition-colors hover:border-[var(--border-strong)]"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
            boxShadow: "var(--shadow-xs)",
          }}
        >
          <div
            className="h-11 w-11 rounded-xl border flex items-center justify-center mb-4"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          >
            <MessageSquare className="h-5 w-5" />
          </div>
          <p className="text-base font-semibold" style={{ color: "var(--text-primary)" }}>
            Private Owner Chat
          </p>
          <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
            Text, photos, PDFs &amp; voice notes
          </p>
        </button>
      </div>

      {/* Recent Activity */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
            Recent Activity (Last 24h)
          </h2>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={onOpenChat}
              className="text-xs font-medium inline-flex items-center gap-0.5"
              style={{ color: "var(--accent)" }}
            >
              View chat <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div
          className="rounded-2xl border overflow-hidden divide-y"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
          }}
        >
          {recent.length === 0 ? (
            <div className="px-4 py-6 text-center">
              <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>
                No messages in the last 24 hours
              </p>
              <p className="text-xs mt-1" style={{ color: "var(--text-secondary)" }}>
                Send a message or voice note to start your shift report.
              </p>
            </div>
          ) : (
            recent.map((msg) => (
              <button
                key={msg.id}
                type="button"
                onClick={onOpenChat}
                className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border-default)" }}
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium truncate" style={{ color: "var(--text-primary)" }}>
                    {msg.sender_role === "owner" ? "Owner" : "You"} •{" "}
                    {msg.message_type === "voice"
                      ? "Voice note"
                      : msg.message_type === "image"
                        ? "Image"
                        : msg.message_type === "document"
                          ? msg.attachment_name || "Document"
                          : msg.body || "Message"}
                  </p>
                  {msg.ai_status && msg.ai_status !== "idle" && (
                    <p className="text-[11px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
                      Status: {msg.ai_status.replace("_", " ")}
                    </p>
                  )}
                </div>
                <span className="text-[11px] tabular-nums shrink-0" style={{ color: "var(--text-muted)" }}>
                  {formatTime(msg.created_at)}
                </span>
              </button>
            ))
          )}
        </div>
      </section>

      {/* AI Processing & Support Info */}
      <div
        className="rounded-2xl border p-4 flex items-start gap-3"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
        }}
      >
        <div
          className="h-8 w-8 rounded-lg flex items-center justify-center shrink-0"
          style={{ backgroundColor: "var(--accent-muted)", color: "var(--accent)" }}
        >
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="space-y-1 text-xs">
          <p className="font-semibold" style={{ color: "var(--text-primary)" }}>
            Automatic AI Processing
          </p>
          <p className="leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            Your business messages and voice notes are transcribed and checked automatically. Uncertain items are sent to the owner for review.
          </p>
        </div>
      </div>

      <div
        className="rounded-2xl border p-4 flex items-start gap-3"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
        }}
      >
        <HelpCircle className="h-4 w-4 shrink-0 mt-0.5" style={{ color: "var(--text-secondary)" }} />
        <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          Messages remain visible on your phone for <strong style={{ color: "var(--text-primary)" }}>24 hours</strong>. The owner keeps the full company record permanently.
        </p>
      </div>
    </div>
  );
}

export function StaffProfileView({
  profile,
  theme,
  onToggleTheme,
  onRequestSignOut,
}: {
  profile: StaffProfile & { phone_number?: string };
  theme: ThemeMode;
  onToggleTheme: () => void;
  onRequestSignOut: () => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto px-4 py-5 space-y-4 max-w-2xl w-full mx-auto">
      <h1 className="text-lg font-semibold tracking-tight" style={{ color: "var(--text-primary)" }}>
        Profile
      </h1>

      <div
        className="rounded-2xl border p-4 space-y-4"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
        }}
      >
        <div className="flex items-center gap-3">
          <div
            className="h-12 w-12 rounded-full flex items-center justify-center font-semibold text-base shrink-0"
            style={{ backgroundColor: "var(--accent-muted)", color: "var(--accent)" }}
          >
            {profile.full_name.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate" style={{ color: "var(--text-primary)" }}>
              {profile.full_name}
            </p>
            <p className="text-xs tabular-nums truncate" style={{ color: "var(--text-secondary)" }}>
              {profile.phone_number || profile.email || "—"}
            </p>
          </div>
        </div>

        <div className="pt-3 border-t space-y-2.5 text-xs" style={{ borderColor: "var(--border-default)" }}>
          <div className="flex items-center justify-between">
            <span style={{ color: "var(--text-secondary)" }}>Account Status</span>
            <StatusBadge variant="success" dot>
              Active Staff
            </StatusBadge>
          </div>
          <div className="flex items-center justify-between">
            <span style={{ color: "var(--text-secondary)" }}>App Version</span>
            <span className="font-medium tabular-nums" style={{ color: "var(--text-primary)" }}>
              v1.0.1
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span style={{ color: "var(--text-secondary)" }}>Message Visibility</span>
            <span className="font-medium" style={{ color: "var(--text-primary)" }}>
              24 hours (private)
            </span>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={onToggleTheme}
        className="w-full rounded-2xl border px-4 h-13 flex items-center justify-between text-sm font-medium"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          color: "var(--text-primary)",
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

      <div
        className="rounded-2xl border p-4 text-xs leading-relaxed"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          color: "var(--text-secondary)",
        }}
      >
        <p className="font-semibold mb-1" style={{ color: "var(--text-primary)" }}>
          Support
        </p>
        If you change your phone or reinstall the app, contact the owner to release your old device and approve your new registration.
      </div>

      <button
        type="button"
        onClick={onRequestSignOut}
        className="w-full h-12 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-2"
        style={{
          backgroundColor: "var(--error-bg)",
          borderColor: "var(--error-border)",
          color: "var(--error-text)",
        }}
      >
        <LogOut className="h-4 w-4" />
        <span>Sign Out</span>
      </button>
    </div>
  );
}

export function StaffBottomNav({
  activeTab,
  onSelectTab,
}: {
  activeTab: StaffNavTab;
  onSelectTab: (tab: StaffNavTab) => void;
}) {
  const items: Array<{ id: StaffNavTab; label: string; icon: typeof Home }> = [
    { id: "home", label: "Home", icon: Home },
    { id: "chat", label: "Chat", icon: MessageSquare },
    { id: "profile", label: "Profile", icon: User },
  ];

  return (
    <nav
      className="shrink-0 border-t px-2 pt-1.5 pb-[max(8px,env(safe-area-inset-bottom))]"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-default)",
      }}
    >
      <div className="max-w-md mx-auto grid grid-cols-3 gap-1">
        {items.map((item) => {
          const active = activeTab === item.id;
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className="h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: active ? "var(--accent-muted)" : "transparent",
                color: active ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
