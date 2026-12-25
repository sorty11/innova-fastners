import { useEffect, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info, LoaderCircle, X } from "lucide-react";
import { hapticLight, hapticWarning } from "../lib/haptics";

export type BadgeVariant = "neutral" | "success" | "warning" | "error" | "info" | "accent";

export function StatusBadge({
  variant = "neutral",
  children,
  dot = false,
}: {
  variant?: BadgeVariant;
  children: ReactNode;
  dot?: boolean;
}) {
  const styles: Record<BadgeVariant, { bg: string; border: string; text: string }> = {
    neutral: {
      bg: "var(--bg-subtle)",
      border: "var(--border-default)",
      text: "var(--text-secondary)",
    },
    success: {
      bg: "var(--success-bg)",
      border: "var(--success-border)",
      text: "var(--success-text)",
    },
    warning: {
      bg: "var(--warning-bg)",
      border: "var(--warning-border)",
      text: "var(--warning-text)",
    },
    error: {
      bg: "var(--error-bg)",
      border: "var(--error-border)",
      text: "var(--error-text)",
    },
    info: {
      bg: "var(--info-bg)",
      border: "var(--info-border)",
      text: "var(--info-text)",
    },
    accent: {
      bg: "var(--accent-muted)",
      border: "var(--accent-border)",
      text: "var(--accent)",
    },
  };
  const s = styles[variant];
  return (
    <span
      style={{
        backgroundColor: s.bg,
        borderColor: s.border,
        color: s.text,
      }}
      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap"
    >
      {dot && (
        <span
          className="h-1.5 w-1.5 rounded-full shrink-0"
          style={{ backgroundColor: s.text }}
        />
      )}
      {children}
    </span>
  );
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1
          className="text-lg sm:text-xl font-semibold tracking-tight truncate"
          style={{ color: "var(--text-primary)" }}
        >
          {title}
        </h1>
        {subtitle && (
          <p className="text-xs sm:text-sm mt-0.5" style={{ color: "var(--text-secondary)" }}>
            {subtitle}
          </p>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function MetricCard({
  label,
  value,
  hint,
  icon,
  tone = "neutral",
  onClick,
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon?: ReactNode;
  tone?: "neutral" | "accent" | "warning" | "error" | "success";
  onClick?: () => void;
}) {
  const accentColor =
    tone === "accent"
      ? "var(--accent)"
      : tone === "warning"
        ? "var(--warning-text)"
        : tone === "error"
          ? "var(--error-text)"
          : tone === "success"
            ? "var(--success-text)"
            : "var(--text-secondary)";

  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={
        onClick
          ? () => {
              hapticLight();
              onClick();
            }
          : undefined
      }
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-default)",
        boxShadow: "var(--shadow-xs)",
      }}
      className={`w-full rounded-xl border p-4 text-left tap-press ${
        onClick ? "hover:border-[var(--border-strong)] cursor-pointer" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium truncate" style={{ color: "var(--text-secondary)" }}>
          {label}
        </span>
        {icon && <span className="shrink-0" style={{ color: accentColor }}>{icon}</span>}
      </div>
      <div
        className="mt-2 text-2xl font-semibold tracking-tight tabular-nums"
        style={{ color: "var(--text-primary)" }}
      >
        {value}
      </div>
      {hint && (
        <p className="mt-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
          {hint}
        </p>
      )}
    </Tag>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center px-6 py-12 anim-fade-in">
      <div
        className="h-11 w-11 rounded-xl border flex items-center justify-center mb-3"
        style={{
          backgroundColor: "var(--bg-subtle)",
          borderColor: "var(--border-default)",
          color: "var(--text-secondary)",
          boxShadow: "var(--shadow-xs)",
        }}
      >
        {icon}
      </div>
      <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>
        {title}
      </p>
      {description && (
        <p className="text-xs mt-1 max-w-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function LoadingSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-14 rounded-xl border animate-pulse"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: "var(--border-default)",
          }}
        />
      ))}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      className="rounded-xl border px-4 py-3 flex items-start gap-2.5 text-xs anim-fade-in"
      style={{
        backgroundColor: "var(--error-bg)",
        borderColor: "var(--error-border)",
        color: "var(--error-text)",
      }}
      role="alert"
    >
      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <p className="leading-relaxed">{message}</p>
        {onRetry && (
          <button
            type="button"
            onClick={() => {
              hapticLight();
              onRetry();
            }}
            className="mt-1.5 font-semibold underline underline-offset-2 tap-press"
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

export function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open || loading) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, loading, onCancel]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-4 anim-fade-in"
      style={{
        backgroundColor: "rgba(15, 20, 26, 0.52)",
        backdropFilter: "blur(4px)",
        WebkitBackdropFilter: "blur(4px)",
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) onCancel();
      }}
    >
      <div
        className="w-full max-w-sm rounded-2xl border p-5 space-y-4 anim-scale-in"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          boxShadow: "var(--shadow-md)",
        }}
      >
        <div className="space-y-1.5">
          <h2 id="confirm-dialog-title" className="text-base font-semibold" style={{ color: "var(--text-primary)" }}>
            {title}
          </h2>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {description}
          </p>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              hapticLight();
              onCancel();
            }}
            className="h-10 rounded-lg border px-4 text-xs font-medium disabled:opacity-50 tap-press hover:border-[var(--border-strong)]"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              if (destructive) hapticWarning();
              else hapticLight();
              onConfirm();
            }}
            className="h-10 rounded-lg px-4 text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-50 tap-press"
            style={{
              backgroundColor: destructive ? "#dc2626" : "var(--accent)",
            }}
          >
            {loading && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Toast({
  message,
  tone = "info",
  onDismiss,
}: {
  message: string;
  tone?: "success" | "error" | "info";
  onDismiss: () => void;
}) {
  if (!message) return null;
  const Icon = tone === "success" ? CheckCircle2 : tone === "error" ? AlertCircle : Info;
  const colors =
    tone === "success"
      ? { bg: "var(--success-bg)", border: "var(--success-border)", text: "var(--success-text)" }
      : tone === "error"
        ? { bg: "var(--error-bg)", border: "var(--error-border)", text: "var(--error-text)" }
        : { bg: "var(--info-bg)", border: "var(--info-border)", text: "var(--info-text)" };

  return (
    <div
      className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-sm rounded-xl border px-3.5 py-2.5 flex items-center gap-2.5 text-xs font-medium anim-toast-in"
      style={{
        backgroundColor: colors.bg,
        borderColor: colors.border,
        color: colors.text,
        boxShadow: "var(--shadow-md)",
      }}
      role="status"
      aria-live="polite"
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span className="flex-1 min-w-0 leading-snug">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="opacity-70 hover:opacity-100 p-0.5 tap-press"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function BrandLogo({ size = 36 }: { size?: number }) {
  return (
    <div
      className="rounded-xl border flex items-center justify-center shrink-0 overflow-hidden"
      style={{
        width: size,
        height: size,
        backgroundColor: "var(--bg-subtle)",
        borderColor: "var(--border-default)",
        boxShadow: "var(--shadow-xs)",
      }}
    >
      <img
        src="/innova-logo.png"
        alt="Innova Ops"
        width={size}
        height={size}
        decoding="async"
        fetchPriority="high"
        className="w-full h-full object-contain p-1"
        onError={(e) => {
          (e.currentTarget as HTMLImageElement).style.display = "none";
        }}
      />
    </div>
  );
}
