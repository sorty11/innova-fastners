import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { App as CapacitorApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";
import {
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { auth, db } from "./lib/firebase";
import { normalizeVoiceNoteBlob } from "./lib/audio";
import {
  sanitizeStorageFileName,
  validateAttachment,
  type StaffProfile,
} from "./lib/chat";

const MEDIA_API_URL = (import.meta.env.VITE_MEDIA_API_URL as string | undefined)?.replace(/\/+$/, "") ?? "";
import {
  CheckCheck,
  FileText,
  LoaderCircle,
  LogOut,
  MessageSquare,
  Mic,
  Paperclip,
  Send,
  Square,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from "lucide-react";
import type {
  FirebaseChatMessage,
  OwnerNavTab,
  OwnerNotification,
  PendingStaffRequest,
  ThemeMode,
} from "./types";
import { formatBytes, formatDuration, formatTime } from "./types";
import {
  BrandLogo,
  ConfirmationDialog,
  StatusBadge,
  Toast,
} from "./components/ui";
import {
  hapticError,
  hapticLight,
  hapticMedium,
  hapticSelection,
  hapticSuccess,
  hapticWarning,
} from "./lib/haptics";
import {
  AuthScreen,
  PendingApprovalScreen,
  SplashLoadingScreen,
} from "./components/StaffViews";

const LazyOwnerAiView = lazy(() =>
  import("./components/OwnerViews").then((m) => ({ default: m.OwnerAiView })),
);
const LazyOwnerMobileNav = lazy(() =>
  import("./components/OwnerViews").then((m) => ({ default: m.OwnerMobileNav })),
);
const LazyOwnerOverviewView = lazy(() =>
  import("./components/OwnerViews").then((m) => ({ default: m.OwnerOverviewView })),
);
const LazyOwnerReportsView = lazy(() =>
  import("./components/OwnerViews").then((m) => ({ default: m.OwnerReportsView })),
);
const LazyOwnerSettingsView = lazy(() =>
  import("./components/OwnerViews").then((m) => ({ default: m.OwnerSettingsView })),
);
const LazyOwnerSidebar = lazy(() =>
  import("./components/OwnerViews").then((m) => ({ default: m.OwnerSidebar })),
);
const LazyOwnerStaffView = lazy(() =>
  import("./components/OwnerViews").then((m) => ({ default: m.OwnerStaffView })),
);

export default function App() {
  const [initializing, setInitializing] = useState(true);
  const [profile, setProfile] = useState<StaffProfile | null>(null);
  const [pendingProfile, setPendingProfile] = useState<PendingStaffRequest | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return localStorage.getItem("innova-ops-theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });
  const [staffMenuOpen, setStaffMenuOpen] = useState(false);
  const [ownerTab, setOwnerTab] = useState<OwnerNavTab>("overview");
  const [ownerComposerMode, setOwnerComposerMode] = useState<"ai" | "reply">("ai");
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);
  const [releaseTarget, setReleaseTarget] = useState<PendingStaffRequest | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: "success" | "error" | "info" } | null>(null);
  const [ownerNotifications, setOwnerNotifications] = useState<OwnerNotification[]>(() => {
    try {
      const raw = localStorage.getItem("innova-ops-owner-notifications");
      return raw ? (JSON.parse(raw) as OwnerNotification[]) : [];
    } catch {
      return [];
    }
  });
  const seenAiStatusRef = useRef<Map<string, string>>(new Map());
  const notificationsPrimedRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem("innova-ops-owner-notifications", JSON.stringify(ownerNotifications.slice(0, 50)));
    } catch {
      // ignore storage errors
    }
  }, [ownerNotifications]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("innova-ops-theme", theme);
    } catch {
      // ignore storage errors
    }
    StatusBar.setStyle({ style: theme === "dark" ? Style.Dark : Style.Light }).catch(() => {});
    StatusBar.setBackgroundColor({ color: theme === "dark" ? "#15191F" : "#FFFFFF" }).catch(() => {});
  }, [theme]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(id);
  }, [toast]);
  const [messages, setMessages] = useState<FirebaseChatMessage[]>([]);
  const [staffDirectory, setStaffDirectory] = useState<StaffProfile[]>([]);
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({});
  const activeMediaFetchesRef = useRef<Set<string>>(new Set());
  const mediaUrlsRef = useRef<Record<string, string>>({});
  const [realtimeStatus, setRealtimeStatus] = useState<"connecting" | "connected" | "offline">("connecting");
  const [pendingRequests, setPendingRequests] = useState<PendingStaffRequest[]>([]);
  const [allStaffProfiles, setAllStaffProfiles] = useState<PendingStaffRequest[]>([]);
  const [releasingStaffId, setReleasingStaffId] = useState<string | null>(null);
  const [showRequests, setShowRequests] = useState(false);
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);
  const [showAiReview, setShowAiReview] = useState(false);
  const [processingReviewId, setProcessingReviewId] = useState<string | null>(null);
  const [expandedTranscripts, setExpandedTranscripts] = useState<Record<string, boolean>>({});
  const [showSheetDiag, setShowSheetDiag] = useState(false);
  const [sheetDiagLoading, setSheetDiagLoading] = useState(false);
  const [sheetDiagResult, setSheetDiagResult] = useState("");
  const [sheetDiagError, setSheetDiagError] = useState("");
  const [sheetDiagCopied, setSheetDiagCopied] = useState(false);

  // Login / Signup state
  const [authMode, setAuthMode] = useState<"login" | "signup">("signup");
  const [fullName, setFullName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authNotice, setAuthNotice] = useState("");

  // Composer state
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [errorBanner, setErrorBanner] = useState("");
  const [failedTexts, setFailedTexts] = useState<Array<{ tempId: string; body: string }>>([]);

  // Voice recording state
  const [recording, setRecording] = useState(false);
  const [recordingMs, setRecordingMs] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordStartRef = useRef<number>(0);
  const recordTimerRef = useRef<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const initialScrollDoneRef = useRef(false);

  const scrollToBottom = useCallback((instant = false) => {
    bottomRef.current?.scrollIntoView({ behavior: instant ? "auto" : "smooth" });
  }, []);

  // Native Android setup: StatusBar, SplashScreen, Hardware Back Button
  useEffect(() => {
    StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
    const rafId = window.requestAnimationFrame(() => {
      SplashScreen.hide().catch(() => {});
    });

    const backListener = CapacitorApp.addListener("backButton", ({ canGoBack }) => {
      if (canGoBack) {
        window.history.back();
      } else {
        CapacitorApp.exitApp();
      }
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      void backListener.then((l) => l.remove());
    };
  }, []);

  // Firebase Auth listener + real-time staff profile check (auto-enters chat on owner approval)
  useEffect(() => {
    let profileUnsub: (() => void) | null = null;

    const authUnsub = onAuthStateChanged(auth, (user) => {
      if (profileUnsub) {
        profileUnsub();
        profileUnsub = null;
      }

      if (!user) {
        initialScrollDoneRef.current = false;
        setProfile(null);
        setPendingProfile(null);
        setMessages([]);
        setInitializing(false);
        return;
      }

      profileUnsub = onSnapshot(
        doc(db, "staff_profiles", user.uid),
        (snap) => {
          if (!snap.exists()) {
            // Anonymous user may still be finishing POST /staff/register
            setProfile(null);
            setPendingProfile(null);
            setInitializing(false);
            return;
          }

          const data = snap.data() as PendingStaffRequest;
          if (!data.is_active || data.approval_status !== "approved") {
            setProfile(null);
            setPendingProfile({ ...data, id: snap.id });
            setAuthError("");
            setInitializing(false);
            return;
          }

          setPendingProfile(null);
          setProfile({ ...data, id: snap.id });
          setAuthError("");
          setInitializing(false);
        },
        (err) => {
          setAuthError(err instanceof Error ? err.message : "Failed to verify staff profile.");
          setInitializing(false);
        },
      );
    });

    return () => {
      if (profileUnsub) profileUnsub();
      authUnsub();
    };
  }, []);

  // Periodic clock tick so staff messages expire immediately after 24h on the client UI
  useEffect(() => {
    if (!profile || profile.role === "owner") return;
    const id = window.setInterval(() => setNowTickMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [profile]);

  // Owner-only single real-time listener for staff directory, management list, and pending requests
  useEffect(() => {
    if (!profile || profile.role !== "owner") {
      setStaffDirectory([]);
      setAllStaffProfiles([]);
      setPendingRequests([]);
      return;
    }

    const q = query(collection(db, "staff_profiles"));
    const unsub = onSnapshot(q, (snapshot) => {
      const allDocs = snapshot.docs.map((d) => ({ ...(d.data() as PendingStaffRequest), id: d.id }));
      setPendingRequests(allDocs.filter((s) => s.approval_status === "pending"));
      const staffOnly = allDocs.filter((s) => s.role === "staff");
      setAllStaffProfiles(staffOnly);
      setStaffDirectory(staffOnly.filter((s) => s.is_active && s.approval_status === "approved"));
    });
    return () => unsub();
  }, [profile]);

  // Firestore real-time messages listener (scoped for staff: own thread + 24h window)
  useEffect(() => {
    if (!profile) return;

    // Use a conservative 23h 55m client cutoff to avoid PERMISSION_DENIED on slightly slow device clocks.
    // The exact 24-hour expiry is still enforced server-side by Firestore Security Rules and the Worker.
    const cutoffTimestamp = Timestamp.fromMillis(Date.now() - (23 * 60 + 55) * 60 * 1000);
    const q =
      profile.role === "owner"
        ? query(collection(db, "ops_messages"), orderBy("created_at", "desc"), limit(200))
        : query(
            collection(db, "ops_messages"),
            where("conversation_staff_id", "==", profile.id),
            where("created_at", ">", cutoffTimestamp),
            orderBy("created_at", "desc"),
            limit(100),
          );

    const unsub = onSnapshot(
      q,
      (snapshot) => {
        const list: FirebaseChatMessage[] = snapshot.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<FirebaseChatMessage, "id">),
          }))
          .reverse();
        setMessages(list);
        setRealtimeStatus("connected");
        const isInitialScroll = !initialScrollDoneRef.current;
        initialScrollDoneRef.current = true;
        setTimeout(() => scrollToBottom(isInitialScroll), isInitialScroll ? 0 : 40);

        if (profile.role === "owner") {
          const isFirstSnapshot = !notificationsPrimedRef.current;
          const newNotifs: OwnerNotification[] = [];
          for (const m of list) {
            const nextStatus = m.ai_status ?? "idle";
            const prevStatus = seenAiStatusRef.current.get(m.id);
            seenAiStatusRef.current.set(m.id, nextStatus);

            // Never notify on initial load, unchanged status, or owner private replies
            if (isFirstSnapshot || prevStatus === nextStatus) continue;
            if (m.sender_role === "owner" && m.recipient_id) continue;
            if (nextStatus !== "logged" && nextStatus !== "needs_review" && nextStatus !== "failed") continue;

            const ext = (m.ai_extracted ?? {}) as Record<string, unknown>;
            const rawAmt = ext.total_amount ?? ext.amount_received ?? ext.fund_amount ?? null;
            const amount = rawAmt !== null && Number.isFinite(Number(rawAmt)) ? Number(rawAmt) : null;
            const category = m.ai_category || "Entry";
            const title =
              nextStatus === "logged"
                ? `${category} recorded`
                : nextStatus === "needs_review"
                  ? "Information Required"
                  : "Processing Failed";
            const summary = m.ai_summary || m.body || m.ai_transcript || m.attachment_name || "Transaction update";
            newNotifs.push({
              id: `${m.id}:${nextStatus}`,
              messageId: m.id,
              status: nextStatus,
              title,
              category,
              summary,
              amount,
              senderName: m.sender_name,
              createdAtMs: Date.now(),
              read: false,
            });
          }
          notificationsPrimedRef.current = true;
          if (newNotifs.length > 0) {
            setOwnerNotifications((prev) => {
              const existingIds = new Set(prev.map((n) => n.id));
              const fresh = newNotifs.filter((n) => !existingIds.has(n.id));
              return fresh.length > 0 ? [...fresh, ...prev].slice(0, 50) : prev;
            });
            const latest = newNotifs[0];
            const amtPart = latest.amount !== null ? ` — ₹${latest.amount}` : "";
            setToast({
              message: `${latest.title} — ${latest.summary}${amtPart}`,
              tone: latest.status === "logged" ? "success" : latest.status === "failed" ? "error" : "info",
            });
          }
        }
      },
      (err) => {
        setRealtimeStatus("offline");
        setErrorBanner(err.message || "Unable to load messages.");
      },
    );

    return () => unsub();
  }, [profile, scrollToBottom]);

  // Revoke created object URLs on unmount
  useEffect(() => {
    return () => {
      Object.values(mediaUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
      mediaUrlsRef.current = {};
    };
  }, []);

  const fetchSingleMedia = useCallback(async (key: string, messageId: string, providedToken?: string) => {
    if (!MEDIA_API_URL || mediaUrlsRef.current[key] || activeMediaFetchesRef.current.has(key)) {
      return;
    }

    activeMediaFetchesRef.current.add(key);
    setMediaErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Not authenticated.");
      const token = providedToken ?? (await user.getIdToken());

      const res = await fetch(
        `${MEDIA_API_URL}/media?key=${encodeURIComponent(key)}&messageId=${encodeURIComponent(messageId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Download failed (HTTP ${res.status})`);
      }

      const blob = await res.blob();
      if (!blob || blob.size === 0) {
        throw new Error("Received empty media file.");
      }

      const objectUrl = URL.createObjectURL(blob);
      mediaUrlsRef.current[key] = objectUrl;
      setMediaUrls((prev) => ({ ...prev, [key]: objectUrl }));
    } catch (err) {
      activeMediaFetchesRef.current.delete(key);
      const message =
        err instanceof TypeError && /fetch/i.test(err.message)
          ? "Network error while loading media."
          : err instanceof Error
            ? err.message
            : "Failed to load media.";
      setMediaErrors((prev) => ({ ...prev, [key]: message }));
    }
  }, []);

  // Fetch authenticated media blobs concurrently for visible messages
  useEffect(() => {
    if (!profile || !MEDIA_API_URL) return;

    const missingItems = messages
      .filter(
        (m): m is FirebaseChatMessage & { attachment_key: string } =>
          Boolean(m.attachment_key) &&
          !mediaUrlsRef.current[m.attachment_key!] &&
          !activeMediaFetchesRef.current.has(m.attachment_key!) &&
          !mediaErrors[m.attachment_key!],
      )
      .map((m) => ({ key: m.attachment_key, messageId: m.id }));

    const seen = new Set<string>();
    const uniqueMissing = missingItems.filter((item) => {
      if (seen.has(item.key)) return false;
      seen.add(item.key);
      return true;
    });

    if (uniqueMissing.length === 0) return;

    let cancelled = false;
    async function loadBatch() {
      const user = auth.currentUser;
      if (!user || cancelled) return;
      try {
        const token = await user.getIdToken();
        if (cancelled) return;
        await Promise.allSettled(
          uniqueMissing.map((item) => fetchSingleMedia(item.key, item.messageId, token)),
        );
      } catch {
        // Individual errors handled in fetchSingleMedia
      }
    }

    void loadBatch();
    return () => {
      cancelled = true;
    };
  }, [messages, profile, fetchSingleMedia, mediaErrors]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setAuthError("");
    setAuthNotice("");
    setLoginLoading(true);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Invalid email or password.");
    } finally {
      setLoginLoading(false);
    }
  }

  async function handleSignup(e: FormEvent) {
    e.preventDefault();
    setAuthError("");
    setAuthNotice("");

    const trimmedName = fullName.trim();
    const trimmedPhone = phoneNumber.trim();

    if (trimmedName.length < 2) {
      setAuthError("Please enter your full name. / कृपया अपना पूरा नाम लिखें।");
      return;
    }
    if (!trimmedPhone) {
      setAuthError("Please enter your mobile number (+91). / कृपया अपना मोबाइल नंबर लिखें।");
      return;
    }
    if (!MEDIA_API_URL) {
      setAuthError("Registration service URL is not configured.");
      return;
    }

    setLoginLoading(true);
    try {
      const user = auth.currentUser ?? (await signInAnonymously(auth)).user;
      const idToken = await user.getIdToken();

      const res = await fetch(`${MEDIA_API_URL}/staff/register`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fullName: trimmedName,
          phoneNumber: trimmedPhone,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        if (user.isAnonymous) {
          await signOut(auth).catch(() => {});
        }
        setAuthError(payload.error || `Registration failed (${res.status}).`);
        return;
      }

      setFullName("");
      setPhoneNumber("");
      setAuthNotice("Account created. Please wait for owner approval.");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Registration failed.");
    } finally {
      setLoginLoading(false);
    }
  }

  async function triggerAiProcessing(messageId: string) {
    if (!MEDIA_API_URL) return;
    try {
      const user = auth.currentUser;
      if (!user) return;
      const token = await user.getIdToken();
      await fetch(`${MEDIA_API_URL}/ai/process`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ messageId }),
      });
    } catch {
      // Non-fatal: Firestore listener will show status or user can retry
    }
  }

  async function triggerOwnerPushNotification(messageId: string) {
    if (!MEDIA_API_URL) return;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await user.getIdToken();
        const res = await fetch(`${MEDIA_API_URL}/push/notify-message`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ messageId }),
        });
        if (res.ok || res.status === 403 || res.status === 404) return;
      } catch {
        // Best-effort retry on transient network error
      }
    }
  }

  async function sendTextMessage(trimmed: string, retryTempId?: string) {
    if (!trimmed || !profile) return;
    const isOwnerGeneralAi = profile.role === "owner" && ownerComposerMode === "ai";
    const isOwnerReply = profile.role === "owner" && ownerComposerMode === "reply";
    if (isOwnerReply && !selectedStaffId) {
      setErrorBanner("Please select a staff member to reply to.");
      return;
    }
    setErrorBanner("");
    setSending(true);
    try {
      const conversationStaffId = isOwnerGeneralAi
        ? null
        : isOwnerReply
          ? selectedStaffId!
          : profile.id;
      const recipientId = isOwnerReply ? selectedStaffId! : null;

      const docRef = await addDoc(collection(db, "ops_messages"), {
        sender_id: profile.id,
        sender_name: profile.full_name,
        sender_role: profile.role,
        conversation_staff_id: conversationStaffId,
        recipient_id: recipientId,
        message_type: "text",
        body: trimmed,
        attachment_url: null,
        attachment_name: null,
        attachment_size: null,
        voice_duration_ms: null,
        ai_status: isOwnerReply ? "idle" : "processing",
        created_at: serverTimestamp(),
      });
      if (retryTempId) {
        setFailedTexts((prev) => prev.filter((item) => item.tempId !== retryTempId));
      } else {
        setText("");
      }
      hapticLight();
      setTimeout(() => scrollToBottom(false), 30);
      if (!isOwnerReply) {
        void triggerAiProcessing(docRef.id);
      }
      if (profile.role === "staff") {
        void triggerOwnerPushNotification(docRef.id);
      }
    } catch {
      hapticError();
      if (!retryTempId) {
        setText("");
        setFailedTexts((prev) => [...prev, { tempId: `failed-${Date.now()}`, body: trimmed }]);
      }
      setErrorBanner("Not sent — check internet and tap to retry.");
    } finally {
      setSending(false);
    }
  }

  async function handleSendText(e: FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    await sendTextMessage(trimmed);
  }

  async function uploadAndSendFile(file: File | Blob, fileName: string, mime: string, voiceDurationMs?: number) {
    if (!profile) return;
    if (profile.role === "owner" && ownerComposerMode === "reply" && !selectedStaffId) {
      setErrorBanner("Please select a staff member to reply to.");
      return;
    }
    setErrorBanner("");

    const validation = validateAttachment({ name: fileName, mime, size: file.size });
    if (!validation.ok) {
      setErrorBanner(validation.error);
      return;
    }

    if (!MEDIA_API_URL) {
      setErrorBanner("Media API URL not configured.");
      return;
    }

    setSending(true);
    setUploading(true);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Not authenticated.");
      const token = await user.getIdToken();

      const safeName = sanitizeStorageFileName(fileName);
      const formData = new FormData();
      formData.append("file", file, safeName);

      const uploadRes = await fetch(`${MEDIA_API_URL}/upload`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });

      const uploadJson = (await uploadRes.json().catch(() => ({}))) as {
        ok?: boolean;
        key?: string;
        error?: string;
      };
      if (!uploadRes.ok || uploadJson.ok === false || typeof uploadJson.key !== "string" || !uploadJson.key) {
        throw new Error(uploadJson.error || `Upload failed (HTTP ${uploadRes.status})`);
      }

      const isOwnerGeneralAi = profile.role === "owner" && ownerComposerMode === "ai";
      const isOwnerReply = profile.role === "owner" && ownerComposerMode === "reply";
      const conversationStaffId = isOwnerGeneralAi
        ? null
        : isOwnerReply
          ? selectedStaffId!
          : profile.id;
      const recipientId = isOwnerReply ? selectedStaffId! : null;

      const docRef = await addDoc(collection(db, "ops_messages"), {
        sender_id: profile.id,
        sender_name: profile.full_name,
        sender_role: profile.role,
        conversation_staff_id: conversationStaffId,
        recipient_id: recipientId,
        message_type: validation.kind,
        body: null,
        attachment_key: uploadJson.key,
        attachment_url: null,
        attachment_name: fileName,
        attachment_size: file.size,
        voice_duration_ms: voiceDurationMs ?? null,
        ai_status: isOwnerReply ? "idle" : "processing",
        created_at: serverTimestamp(),
      });
      hapticSuccess();
      setTimeout(() => scrollToBottom(false), 30);
      if (!isOwnerReply) {
        void triggerAiProcessing(docRef.id);
      }
      if (profile.role === "staff") {
        void triggerOwnerPushNotification(docRef.id);
      }
    } catch (err) {
      hapticError();
      const message =
        err instanceof TypeError && /fetch/i.test(err.message)
          ? "Network error: could not reach media server. Please check your internet and try again."
          : err instanceof Error
            ? err.message
            : "Failed to send attachment.";
      setErrorBanner(message);
    } finally {
      setSending(false);
      setUploading(false);
    }
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await uploadAndSendFile(file, file.name, file.type);
  }

  async function startRecording() {
    setErrorBanner("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setErrorBanner("Voice recording is not supported on this device.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "audio/mp4";

      const recorder = new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: 128000,
      });
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (recordTimerRef.current) {
          window.clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        const duration = Date.now() - recordStartRef.current;
        const chunks = audioChunksRef.current;
        setRecording(false);
        setRecordingMs(0);

        if (chunks.length === 0 || duration < 400) return;
        const rawBlob = new Blob(chunks, { type: mimeType });
        const normalized = await normalizeVoiceNoteBlob(rawBlob, mimeType);
        await uploadAndSendFile(
          normalized.blob,
          `voice-note-${Date.now()}.${normalized.ext}`,
          normalized.mime,
          duration,
        );
      };

      mediaRecorderRef.current = recorder;
      recordStartRef.current = Date.now();
      setRecording(true);
      setRecordingMs(0);
      hapticMedium();
      recordTimerRef.current = window.setInterval(() => {
        setRecordingMs(Date.now() - recordStartRef.current);
      }, 250);
      recorder.start();
    } catch {
      hapticError();
      setErrorBanner("Microphone permission denied or unavailable.");
    }
  }

  function stopRecording(cancel = false) {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;
    if (cancel) {
      audioChunksRef.current = [];
      hapticSelection();
    } else {
      hapticLight();
    }
    if (recorder.state !== "inactive") recorder.stop();
  }

  async function handleDelete(messageId: string) {
    try {
      await deleteDoc(doc(db, "ops_messages", messageId));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to delete message.");
    }
  }

  // Owner-only native FCM push notification registration (staff devices NEVER register).
  useEffect(() => {
    if (!profile || profile.role !== "owner" || !Capacitor.isNativePlatform()) {
      return;
    }

    let cancelled = false;
    const handles: Array<{ remove: () => Promise<void> }> = [];
    const deviceId = (() => {
      try {
        const key = "innova-ops-owner-device-id";
        let id = localStorage.getItem(key);
        if (!id) {
          id = typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          localStorage.setItem(key, id);
        }
        return id;
      } catch {
        return `dev-${profile.id}`;
      }
    })();

    async function setupPush() {
      try {
        const permStatus = await PushNotifications.checkPermissions();
        let granted = permStatus.receive === "granted";
        if (!granted && permStatus.receive !== "denied") {
          const req = await PushNotifications.requestPermissions();
          granted = req.receive === "granted";
        }
        if (!granted || cancelled) return;

        const regHandle = await PushNotifications.addListener("registration", (token) => {
          if (cancelled || !token.value) return;
          void setDoc(
            doc(db, "owner_devices", deviceId),
            {
              owner_uid: profile!.id,
              fcm_token: token.value,
              platform: Capacitor.getPlatform(),
              updated_at: serverTimestamp(),
            },
            { merge: true },
          ).catch(() => {});
        });
        handles.push(regHandle);

        const errHandle = await PushNotifications.addListener("registrationError", () => {
          // Non-fatal: in-app listeners remain active
        });
        handles.push(errHandle);

        const recvHandle = await PushNotifications.addListener("pushNotificationReceived", (notif) => {
          if (cancelled) return;
          const label = [notif.title, notif.body].filter(Boolean).join(" — ");
          if (label) {
            setToast({ message: label, tone: "info" });
          }
        });
        handles.push(recvHandle);

        const actionHandle = await PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
          if (cancelled) return;
          const data = (action.notification.data ?? {}) as { conversationStaffId?: string };
          if (data.conversationStaffId) {
            setSelectedStaffId(data.conversationStaffId);
            setOwnerComposerMode("reply");
            setOwnerTab("conversations");
          }
        });
        handles.push(actionHandle);

        if (!cancelled) {
          await PushNotifications.register();
        }
      } catch {
        // Non-fatal on devices without Play Services
      }
    }

    void setupPush();

    return () => {
      cancelled = true;
      handles.forEach((h) => {
        void h.remove().catch(() => {});
      });
    };
  }, [profile]);

  async function handleSignOut() {
    if (profile?.role === "owner" && Capacitor.isNativePlatform()) {
      try {
        const deviceId = localStorage.getItem("innova-ops-owner-device-id");
        if (deviceId) {
          await deleteDoc(doc(db, "owner_devices", deviceId)).catch(() => {});
        }
      } catch {
        // Ignore storage errors during logout
      }
    }
    await signOut(auth);
  }

  async function handleApproveRequest(staffId: string) {
    if (!profile || profile.role !== "owner") return;
    setProcessingRequestId(staffId);
    try {
      await updateDoc(doc(db, "staff_profiles", staffId), {
        approval_status: "approved",
        is_active: true,
        role: "staff",
      });
      hapticSuccess();
    } catch (err) {
      hapticError();
      setErrorBanner(err instanceof Error ? err.message : "Failed to approve staff.");
    } finally {
      setProcessingRequestId(null);
    }
  }

  async function handleRejectRequest(staffId: string) {
    if (!profile || profile.role !== "owner") return;
    setProcessingRequestId(staffId);
    try {
      await updateDoc(doc(db, "staff_profiles", staffId), {
        approval_status: "rejected",
        is_active: false,
      });
      hapticWarning();
    } catch (err) {
      hapticError();
      setErrorBanner(err instanceof Error ? err.message : "Failed to reject staff.");
    } finally {
      setProcessingRequestId(null);
    }
  }

  async function handleReleasePhoneNumber(staff: PendingStaffRequest) {
    if (!profile || profile.role !== "owner" || !MEDIA_API_URL || !staff.phone_number) return;
    setReleasingStaffId(staff.id);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Not authenticated.");
      const token = await user.getIdToken();
      const res = await fetch(`${MEDIA_API_URL}/staff/release-phone`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          staffUid: staff.id,
          phoneNumber: staff.phone_number,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(payload.error || `Failed to release phone (${res.status}).`);
      }
      setReleaseTarget(null);
      hapticSuccess();
      setToast({ message: `Released ${staff.phone_number}`, tone: "success" });
    } catch (err) {
      hapticError();
      setErrorBanner(err instanceof Error ? err.message : "Failed to release phone number.");
      setToast({ message: err instanceof Error ? err.message : "Release failed.", tone: "error" });
    } finally {
      setReleasingStaffId(null);
    }
  }

  async function handleReviewDecision(
    msg: FirebaseChatMessage,
    decision: "approve" | "reject",
  ) {
    if (!profile || profile.role !== "owner" || !MEDIA_API_URL) return;
    setProcessingReviewId(msg.id);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Not authenticated.");
      const token = await user.getIdToken();

      const res = await fetch(`${MEDIA_API_URL}/ai/review`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messageId: msg.id,
          decision,
          extraction: msg.ai_extracted ?? undefined,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Review failed (${res.status})`);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to submit AI review.");
    } finally {
      setProcessingReviewId(null);
    }
  }

  async function handleInspectGoogleSheet() {
    if (!profile || profile.role !== "owner" || !MEDIA_API_URL) return;
    setShowSheetDiag(true);
    setSheetDiagLoading(true);
    setSheetDiagError("");
    setSheetDiagResult("");
    setSheetDiagCopied(false);

    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Not authenticated.");
      const token = await user.getIdToken();

      const res = await fetch(`${MEDIA_API_URL}/ai/inspect-sheet`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });

      const rawText = await res.text();
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(rawText) as { error?: string };
          if (parsed.error) msg = `HTTP ${res.status}: ${parsed.error}`;
        } catch {
          if (rawText) msg = `HTTP ${res.status}: ${rawText.slice(0, 200)}`;
        }
        setSheetDiagError(msg);
        return;
      }

      try {
        const parsed = JSON.parse(rawText);
        setSheetDiagResult(JSON.stringify(parsed, null, 2));
      } catch {
        setSheetDiagResult(rawText);
      }
    } catch (err) {
      setSheetDiagError(err instanceof Error ? err.message : "Failed to inspect Google Sheet.");
    } finally {
      setSheetDiagLoading(false);
    }
  }

  async function handleCopySheetDiag() {
    if (!sheetDiagResult) return;
    try {
      await navigator.clipboard.writeText(sheetDiagResult);
      setSheetDiagCopied(true);
      setTimeout(() => setSheetDiagCopied(false), 2000);
    } catch {
      setSheetDiagError("Unable to copy to clipboard.");
    }
  }

  if (initializing) {
    return <SplashLoadingScreen />;
  }

  if (!profile && pendingProfile) {
    return (
      <PendingApprovalScreen
        pendingProfile={pendingProfile}
        onSignOut={() => void handleSignOut()}
      />
    );
  }

  if (!profile) {
    return (
      <AuthScreen
        authMode={authMode}
        setAuthMode={setAuthMode}
        fullName={fullName}
        setFullName={setFullName}
        phoneNumber={phoneNumber}
        setPhoneNumber={setPhoneNumber}
        email={email}
        setEmail={setEmail}
        password={password}
        setPassword={setPassword}
        loginLoading={loginLoading}
        authError={authError}
        authNotice={authNotice}
        onClearFeedback={() => {
          setAuthError("");
          setAuthNotice("");
        }}
        onLogin={handleLogin}
        onSignup={handleSignup}
      />
    );
  }

  const toggleTheme = () => setTheme((prev) => (prev === "light" ? "dark" : "light"));
  const reviewQueueCount = messages.filter((m) => m.ai_status === "needs_review").length;
  const isOwner = profile.role === "owner";

  // Owner non-chat views render inside the responsive Enterprise Console shell (lazy-loaded)
  if (isOwner && ownerTab !== "conversations") {
    return (
      <Suspense fallback={<SplashLoadingScreen />}>
        <div
          className="h-dvh flex flex-col lg:flex-row pt-[env(safe-area-inset-top)]"
          style={{ backgroundColor: "var(--bg-app)", color: "var(--text-primary)" }}
        >
          <LazyOwnerSidebar
            activeTab={ownerTab}
            onSelectTab={setOwnerTab}
            pendingCount={pendingRequests.length}
            reviewCount={reviewQueueCount}
            profile={profile}
            onRequestSignOut={() => setConfirmSignOutOpen(true)}
          />

          <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
            {/* Compact mobile top bar */}
            <div
              className="lg:hidden shrink-0 h-14 px-4 border-b flex items-center justify-between gap-2 surface-glass"
              style={{
                borderColor: "var(--border-default)",
              }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <BrandLogo size={32} />
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">Innova Ops</p>
                  <p className="text-[10px] truncate" style={{ color: "var(--text-secondary)" }}>
                    Owner Console
                  </p>
                </div>
              </div>
              <StatusBadge
                variant={realtimeStatus === "connected" ? "success" : realtimeStatus === "offline" ? "error" : "warning"}
                dot
              >
                {realtimeStatus === "connected" ? "Live" : realtimeStatus}
              </StatusBadge>
            </div>

            {ownerTab === "overview" && (
              <LazyOwnerOverviewView
                staffDirectory={staffDirectory}
                pendingRequests={pendingRequests}
                messages={messages}
                notifications={ownerNotifications}
                onOpenNotification={() => {
                  setOwnerNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
                  setOwnerTab("ai");
                }}
                onNavigate={setOwnerTab}
              />
            )}
            {ownerTab === "staff" && (
              <LazyOwnerStaffView
                pendingRequests={pendingRequests}
                allStaffProfiles={allStaffProfiles}
                processingRequestId={processingRequestId}
                releasingStaffId={releasingStaffId}
                onApprove={(id) => void handleApproveRequest(id)}
                onReject={(id) => void handleRejectRequest(id)}
                onRequestReleasePhone={(staff) => setReleaseTarget(staff)}
              />
            )}
            {ownerTab === "ai" && (
              <LazyOwnerAiView
                messages={messages}
                processingReviewId={processingReviewId}
                onReviewDecision={(msg, decision) => void handleReviewDecision(msg, decision)}
                onRetryAi={(id) => void triggerAiProcessing(id)}
              />
            )}
            {ownerTab === "reports" && (
              <LazyOwnerReportsView
                onInspectGoogleSheet={() => void handleInspectGoogleSheet()}
                onOpenSettings={() => setOwnerTab("settings")}
              />
            )}
            {ownerTab === "settings" && (
              <LazyOwnerSettingsView
                profile={profile}
                theme={theme}
                onToggleTheme={toggleTheme}
                realtimeStatus={realtimeStatus}
                mediaApiConfigured={Boolean(MEDIA_API_URL)}
                onRequestSignOut={() => setConfirmSignOutOpen(true)}
              />
            )}
          </main>

          <LazyOwnerMobileNav
            activeTab={ownerTab}
            onSelectTab={setOwnerTab}
            pendingCount={pendingRequests.length}
            reviewCount={reviewQueueCount}
          />

          {showSheetDiag && (
            <div
              className="fixed inset-0 z-50 flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] anim-fade-in"
              style={{ backgroundColor: "var(--bg-app)", color: "var(--text-primary)" }}
            >
              <div
                className="px-4 py-3.5 border-b flex items-center justify-between gap-2 surface-glass"
                style={{ borderColor: "var(--border-default)" }}
              >
                <div>
                  <h2 className="text-base font-semibold">Google Sheet Diagnostic</h2>
                  <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    Read-only workbook inspection
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {sheetDiagResult && (
                    <button
                      type="button"
                      onClick={() => void handleCopySheetDiag()}
                      className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white tap-press"
                      style={{ backgroundColor: "var(--accent)" }}
                    >
                      {sheetDiagCopied ? "Copied!" : "Copy JSON"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowSheetDiag(false)}
                    className="rounded-lg border px-3 py-1.5 text-xs font-medium tap-press"
                    style={{ borderColor: "var(--border-default)", backgroundColor: "var(--bg-surface)" }}
                  >
                    Close
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto scroll-region p-4">
                {sheetDiagLoading && (
                  <div className="h-full flex flex-col items-center justify-center gap-2 text-sm" style={{ color: "var(--text-secondary)" }}>
                    <LoaderCircle className="h-5 w-5 animate-spin" style={{ color: "var(--accent)" }} />
                    <span>Inspecting Google Sheet tabs…</span>
                  </div>
                )}
                {sheetDiagError && (
                  <div
                    className="rounded-xl border p-4 text-xs"
                    style={{
                      backgroundColor: "var(--error-bg)",
                      borderColor: "var(--error-border)",
                      color: "var(--error-text)",
                    }}
                  >
                    {sheetDiagError}
                  </div>
                )}
                {sheetDiagResult && (
                  <pre
                    className="rounded-xl border p-3 text-[11px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {sheetDiagResult}
                  </pre>
                )}
              </div>
            </div>
          )}

          <ConfirmationDialog
            open={confirmSignOutOpen}
            title="Sign out of Innova Ops?"
            description="You can sign back in anytime using your owner email and password."
            confirmLabel="Sign Out"
            destructive
            onConfirm={() => {
              setConfirmSignOutOpen(false);
              void handleSignOut();
            }}
            onCancel={() => setConfirmSignOutOpen(false)}
          />

          <ConfirmationDialog
            open={Boolean(releaseTarget)}
            title="Release phone number?"
            description={
              releaseTarget
                ? `This will deactivate ${releaseTarget.full_name} (${releaseTarget.phone_number}) so they can register a new device with fresh approval. All old messages and AI records remain intact.`
                : ""
            }
            confirmLabel="Release Phone"
            destructive
            loading={Boolean(releaseTarget && releasingStaffId === releaseTarget.id)}
            onConfirm={() => {
              if (releaseTarget) void handleReleasePhoneNumber(releaseTarget);
            }}
            onCancel={() => setReleaseTarget(null)}
          />

          {toast && <Toast message={toast.message} tone={toast.tone} onDismiss={() => setToast(null)} />}
        </div>
      </Suspense>
    );
  }

  // Approved staff go directly into the private chat (no Home dashboard or bottom nav).

  return (
    <div
      className="h-dvh flex flex-col"
      style={{ backgroundColor: "var(--bg-app)", color: "var(--text-primary)" }}
    >
      {/* Header */}
      <header
        className="shrink-0 surface-glass border-b px-3.5 pt-[max(10px,env(safe-area-inset-top))] pb-2.5 space-y-2.5 z-20"
        style={{
          borderColor: "var(--border-default)",
          boxShadow: "var(--shadow-xs)",
        }}
      >
        {/* Row 1: Brand on left, Actions on right */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo size={38} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1
                  className="font-semibold text-[15px] tracking-tight truncate"
                  style={{ color: "var(--text-primary)" }}
                >
                  Innova Ops
                </h1>
                <StatusBadge
                  variant={
                    realtimeStatus === "connected"
                      ? "success"
                      : realtimeStatus === "connecting"
                        ? "warning"
                        : "error"
                  }
                  dot
                >
                  {realtimeStatus === "connected" ? "Live" : realtimeStatus === "connecting" ? "Sync" : "Offline"}
                </StatusBadge>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-[11px] font-medium truncate" style={{ color: "var(--text-secondary)" }}>
                  {profile.full_name}
                </span>
                <span
                  className="rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider border"
                  style={
                    profile.role === "owner"
                      ? {
                          backgroundColor: "var(--accent-muted)",
                          borderColor: "var(--accent-border)",
                          color: "var(--accent)",
                        }
                      : {
                          backgroundColor: "var(--bg-subtle)",
                          borderColor: "var(--border-default)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  {profile.role}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 relative shrink-0">
            {isOwner ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    hapticSelection();
                    setOwnerTab("overview");
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium shrink-0 min-h-[36px] tap-press hover:border-[var(--border-strong)]"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                >
                  <span>← Console</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    hapticLight();
                    setConfirmSignOutOpen(true);
                  }}
                  aria-label="Sign out"
                  className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium shrink-0 min-h-[36px] tap-press hover:border-[var(--border-strong)]"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    hapticLight();
                    setStaffMenuOpen((v) => !v);
                  }}
                  aria-expanded={staffMenuOpen}
                  aria-label="Account menu"
                  className="h-9 w-9 rounded-full border text-xs font-semibold flex items-center justify-center shrink-0 tap-press"
                  style={{
                    backgroundColor: "var(--accent-muted)",
                    borderColor: "var(--accent-border)",
                    color: "var(--accent)",
                  }}
                >
                  {profile.full_name.slice(0, 1).toUpperCase()}
                </button>
                {staffMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-30"
                      aria-hidden="true"
                      onClick={() => setStaffMenuOpen(false)}
                    />
                    <div
                      className="absolute right-0 top-11 z-40 w-56 rounded-xl border p-3 space-y-2.5 text-left anim-scale-in"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-default)",
                        boxShadow: "var(--shadow-md)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <div className="space-y-0.5">
                        <p className="text-xs font-semibold truncate">{profile.full_name}</p>
                        <p className="text-[11px] tabular-nums truncate" style={{ color: "var(--text-secondary)" }}>
                          {(profile as StaffProfile & { phone_number?: string }).phone_number || profile.email || "—"}
                        </p>
                      </div>
                      <div
                        className="flex items-center justify-between pt-2 border-t text-[11px]"
                        style={{ borderColor: "var(--border-default)" }}
                      >
                        <span style={{ color: "var(--text-secondary)" }}>Status</span>
                        <StatusBadge variant="success" dot>
                          Active Staff
                        </StatusBadge>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          hapticLight();
                          setStaffMenuOpen(false);
                          setConfirmSignOutOpen(true);
                        }}
                        className="w-full h-9 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 tap-press"
                        style={{
                          backgroundColor: "var(--error-bg)",
                          borderColor: "var(--error-border)",
                          color: "var(--error-text)",
                        }}
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        Sign Out
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* Row 2 (Owner only): Compact Staff Requests & AI Review controls */}
        {profile.role === "owner" && (
          <div
            className="flex gap-1.5 rounded-xl p-1 border"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-default)",
            }}
          >
            <button
              type="button"
              onClick={() => {
                hapticLight();
                setShowRequests(true);
              }}
              className="flex-1 min-h-[38px] rounded-lg border px-3 py-1.5 flex items-center justify-between text-xs font-medium tap-press hover:border-[var(--border-strong)]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                <span>Staff Requests</span>
              </span>
              <span
                className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums"
                style={
                  pendingRequests.length > 0
                    ? { backgroundColor: "var(--accent)", color: "#ffffff" }
                    : { backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }
                }
              >
                {pendingRequests.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                hapticLight();
                setShowAiReview(true);
              }}
              className="flex-1 min-h-[38px] rounded-lg border px-3 py-1.5 flex items-center justify-between text-xs font-medium tap-press hover:border-[var(--border-strong)]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <span>Alerts</span>
              <span
                className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums"
                style={
                  messages.some((m) => m.alert_level === "red" || m.sheets_sync_status === "failed")
                    ? {
                        backgroundColor: "var(--error-bg)",
                        color: "var(--error-text)",
                        border: "1px solid var(--error-border)",
                      }
                    : { backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }
                }
              >
                {messages.filter((m) => m.alert_level === "red" || m.sheets_sync_status === "failed").length}
              </span>
            </button>
          </div>
        )}
      </header>

      {/* Owner Staff Requests Modal */}
      {showRequests && profile.role === "owner" && (
        <div
          className="fixed inset-0 z-50 flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] anim-fade-in"
          style={{ backgroundColor: "var(--bg-app)", color: "var(--text-primary)" }}
          role="dialog"
          aria-modal="true"
          aria-label="Staff Requests"
        >
          <div
            className="px-4 py-3.5 border-b flex items-center justify-between gap-2 surface-glass"
            style={{ borderColor: "var(--border-default)" }}
          >
            <div>
              <h2 className="text-base font-semibold">Staff Requests / नए स्टाफ अनुरोध</h2>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Approve or reject new staff accounts
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowRequests(false)}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium shrink-0 tap-press"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              Close / बंद करें
            </button>
          </div>

          <div
            className="px-4 py-2.5 border-b"
            style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-default)" }}
          >
            <button
              type="button"
              onClick={() => void handleInspectGoogleSheet()}
              className="w-full min-h-[42px] rounded-xl border px-4 py-2 text-xs font-semibold flex items-center justify-center gap-2 tap-press hover:border-[var(--border-strong)]"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <FileText className="h-4 w-4" style={{ color: "var(--accent)" }} />
              <span>Inspect Google Sheet (Read-Only Diagnostic)</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto scroll-region p-4 space-y-3">
            {pendingRequests.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4" style={{ color: "var(--text-secondary)" }}>
                <Users className="h-10 w-10 mb-2 opacity-40" />
                <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>No pending requests</p>
                <p className="text-xs mt-1">कोई नया अनुरोध लंबित नहीं है।</p>
              </div>
            ) : (
              pendingRequests.map((req) => (
                <div
                  key={req.id}
                  className="rounded-2xl border p-4 space-y-3"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-default)",
                    boxShadow: "var(--shadow-xs)",
                  }}
                >
                  <div>
                    <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>{req.full_name}</p>
                    <p className="text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>{req.phone_number || req.email}</p>
                    {req.created_at && (
                      <p className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>
                        Requested: {req.created_at.toDate().toLocaleDateString()}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-2.5">
                    <button
                      type="button"
                      disabled={processingRequestId === req.id}
                      onClick={() => void handleApproveRequest(req.id)}
                      className="flex-1 h-11 rounded-xl text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 tap-press"
                      style={{ backgroundColor: "#16a34a" }}
                    >
                      <UserCheck className="h-4 w-4" />
                      <span>Approve / मंज़ूर करें</span>
                    </button>
                    <button
                      type="button"
                      disabled={processingRequestId === req.id}
                      onClick={() => void handleRejectRequest(req.id)}
                      className="flex-1 h-11 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 tap-press"
                      style={{
                        backgroundColor: "var(--error-bg)",
                        borderColor: "var(--error-border)",
                        color: "var(--error-text)",
                      }}
                    >
                      <UserX className="h-4 w-4" />
                      <span>Reject / अस्वीकार करें</span>
                    </button>
                  </div>
                </div>
              ))
            )}
            <div className="pt-4 mt-4 border-t space-y-2.5" style={{ borderColor: "var(--border-default)" }}>
              <div>
                <h3 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>Staff Management</h3>
                <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  Deactivate old device &amp; release phone number for re-registration.
                </p>
              </div>
              {allStaffProfiles.length === 0 ? (
                <p className="text-xs" style={{ color: "var(--text-muted)" }}>No staff accounts found.</p>
              ) : (
                allStaffProfiles.map((staff) => (
                  <div
                    key={`mgmt-${staff.id}`}
                    className="rounded-xl border p-3 flex items-center justify-between gap-2"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-default)",
                    }}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate" style={{ color: "var(--text-primary)" }}>{staff.full_name}</p>
                      <p className="text-xs tabular-nums truncate" style={{ color: "var(--text-secondary)" }}>{staff.phone_number || staff.email || "No phone"}</p>
                      <p className="text-[11px] mt-0.5" style={{ color: "var(--text-muted)" }}>
                        Status: {staff.is_active ? "Active" : "Inactive"} • {staff.approval_status || "unknown"}
                      </p>
                    </div>
                    {staff.phone_number && staff.approval_status !== "released" && (
                      <button
                        type="button"
                        disabled={releasingStaffId === staff.id}
                        onClick={() => setReleaseTarget(staff)}
                        className="shrink-0 rounded-lg border px-2.5 py-2 text-[11px] font-semibold disabled:opacity-50 tap-press"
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
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Owner Google Sheet Diagnostic Modal */}
      {showSheetDiag && profile.role === "owner" && (
        <div
          className="fixed inset-0 z-50 flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] anim-fade-in"
          style={{ backgroundColor: "var(--bg-app)", color: "var(--text-primary)" }}
          role="dialog"
          aria-modal="true"
          aria-label="Google Sheet Diagnostic"
        >
          <div
            className="px-4 py-3.5 border-b flex items-center justify-between gap-2 surface-glass"
            style={{ borderColor: "var(--border-default)" }}
          >
            <div>
              <h2 className="text-base font-semibold">Google Sheet Diagnostic</h2>
              <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>Read-only workbook inspection</p>
            </div>
            <div className="flex items-center gap-2">
              {sheetDiagResult && (
                <button
                  type="button"
                  onClick={() => void handleCopySheetDiag()}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white tap-press"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {sheetDiagCopied ? "Copied!" : "Copy Results"}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowSheetDiag(false)}
                className="rounded-lg border px-3 py-1.5 text-xs font-medium tap-press"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                Close
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto scroll-region p-4">
            {sheetDiagLoading && (
              <div className="flex items-center gap-2 text-sm" style={{ color: "var(--text-secondary)" }}>
                <LoaderCircle className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                <span>Inspecting Google Sheet…</span>
              </div>
            )}

            {sheetDiagError && (
              <div
                className="rounded-xl border p-4 text-xs"
                style={{
                  backgroundColor: "var(--error-bg)",
                  borderColor: "var(--error-border)",
                  color: "var(--error-text)",
                }}
              >
                {sheetDiagError}
              </div>
            )}

            {sheetDiagResult && (
              <pre
                className="rounded-xl border p-3 text-[11px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                {sheetDiagResult}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* Owner AI Review Queue Modal */}
      {showAiReview && profile.role === "owner" && (
        <div
          className="fixed inset-0 z-50 flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] anim-fade-in"
          style={{ backgroundColor: "var(--bg-app)", color: "var(--text-primary)" }}
          role="dialog"
          aria-modal="true"
          aria-label="AI Review Queue"
        >
          <div
            className="px-4 py-3.5 border-b flex items-center justify-between surface-glass"
            style={{ borderColor: "var(--border-default)" }}
          >
            <div>
              <h2 className="text-base font-semibold">Owner Alerts &amp; Exceptions</h2>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Only high-impact anomalies and sync failures require attention
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAiReview(false)}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium tap-press"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              Close
            </button>
          </div>

          <div className="flex-1 overflow-y-auto scroll-region p-4 space-y-3">
            {messages.filter((m) => m.ai_status === "needs_review").length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4" style={{ color: "var(--text-secondary)" }}>
                <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>
                  No transactions pending review
                </p>
              </div>
            ) : (
              messages
                .filter((m) => m.ai_status === "needs_review")
                .map((m) => (
                  <div
                    key={m.id}
                    className="rounded-2xl border p-4 space-y-2.5"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-default)",
                      boxShadow: "var(--shadow-xs)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold" style={{ color: "var(--accent)" }}>{m.sender_name}</span>
                      <StatusBadge variant="warning">{m.ai_category ?? "Unclassified"}</StatusBadge>
                    </div>
                    {m.body && <p className="text-sm" style={{ color: "var(--text-primary)" }}>{m.body}</p>}
                    {m.ai_transcript && (
                      <p className="text-xs italic" style={{ color: "var(--text-secondary)" }}>“{m.ai_transcript}”</p>
                    )}
                    {m.ai_summary && (
                      <p className="text-xs" style={{ color: "var(--info-text)" }}>{m.ai_summary}</p>
                    )}
                    {m.ai_error && (
                      <p
                        className="text-xs rounded-lg border px-2.5 py-1.5"
                        style={{
                          backgroundColor: "var(--warning-bg)",
                          borderColor: "var(--warning-border)",
                          color: "var(--warning-text)",
                        }}
                      >
                        Reason: {m.ai_error}
                      </p>
                    )}
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        disabled={processingReviewId === m.id}
                        onClick={() => {
                          hapticLight();
                          void handleReviewDecision(m, "approve");
                        }}
                        className="flex-1 h-11 rounded-xl text-xs font-semibold text-white disabled:opacity-50 tap-press"
                        style={{ backgroundColor: "#16a34a" }}
                      >
                        Approve &amp; Record
                      </button>
                      <button
                        type="button"
                        disabled={processingReviewId === m.id}
                        onClick={() => {
                          hapticLight();
                          void handleReviewDecision(m, "reject");
                        }}
                        className="flex-1 h-11 rounded-xl border text-xs font-semibold disabled:opacity-50 tap-press"
                        style={{
                          backgroundColor: "var(--error-bg)",
                          borderColor: "var(--error-border)",
                          color: "var(--error-text)",
                        }}
                      >
                        Ignore / Reject
                      </button>
                    </div>
                  </div>
                ))
            )}
          </div>
        </div>
      )}

      {/* Owner staff conversation filter bar */}
      {profile.role === "owner" && staffDirectory.length > 0 && (
        <div
          className="shrink-0 border-b px-3 py-2 flex items-center gap-1.5 overflow-x-auto"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              if (selectedStaffId !== null) hapticSelection();
              setSelectedStaffId(null);
            }}
            className="shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-medium tap-press"
            style={
              selectedStaffId === null
                ? {
                    backgroundColor: "var(--accent)",
                    borderColor: "var(--accent)",
                    color: "#ffffff",
                  }
                : {
                    backgroundColor: "var(--bg-subtle)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-secondary)",
                  }
            }
          >
            All Staff
          </button>
          {staffDirectory.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                if (selectedStaffId !== s.id) hapticSelection();
                setSelectedStaffId(s.id);
              }}
              className="shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-medium tap-press"
              style={
                selectedStaffId === s.id
                  ? {
                      backgroundColor: "var(--accent)",
                      borderColor: "var(--accent)",
                      color: "#ffffff",
                    }
                  : {
                      backgroundColor: "var(--bg-subtle)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-secondary)",
                    }
              }
            >
              {s.full_name}
            </button>
          ))}
        </div>
      )}

      {/* Messages */}
      <main className="flex-1 overflow-y-auto scroll-region px-3 py-4 space-y-2.5 max-w-3xl w-full mx-auto">
        {(() => {
          const visibleMessages = messages.filter((m) => {
            if (profile.role === "owner") {
              return selectedStaffId ? m.conversation_staff_id === selectedStaffId : true;
            }
            if (m.conversation_staff_id !== profile.id) return false;
            if (!m.created_at) return true;
            return nowTickMs - m.created_at.toMillis() < 24 * 60 * 60 * 1000;
          });
          if (visibleMessages.length === 0) {
            return (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 anim-fade-in">
                <div
                  className="h-12 w-12 rounded-2xl border flex items-center justify-center mb-3"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-muted)",
                    boxShadow: "var(--shadow-xs)",
                  }}
                >
                  <MessageSquare className="h-5 w-5" />
                </div>
                <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>
                  No messages yet
                </p>
                <p className="text-xs mt-1 max-w-xs" style={{ color: "var(--text-secondary)" }}>
                  {profile.role === "owner" && !selectedStaffId
                    ? "Send a General AI Entry below, or select a staff member to reply privately."
                    : "Send a text, photo, document, or voice note."}
                </p>
              </div>
            );
          }
          const deferThreshold = Math.max(0, visibleMessages.length - 12);
          return visibleMessages.map((msg, idx) => {
            const isOwn = msg.sender_id === profile.id;
            const resolvedMediaUrl = msg.attachment_key
              ? mediaUrls[msg.attachment_key]
              : msg.attachment_url;
            const mediaError = msg.attachment_key ? mediaErrors[msg.attachment_key] : undefined;
            const isDeferred = idx < deferThreshold;

            return (
              <div
                key={msg.id}
                className={`flex ${isOwn ? "justify-end" : "justify-start"} ${isDeferred ? "msg-row-deferred" : ""}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl border px-3.5 py-2.5 ${
                    isOwn ? "rounded-tr-sm" : "rounded-tl-sm"
                  }`}
                  style={
                    isOwn
                      ? {
                          backgroundColor: "var(--accent-muted)",
                          borderColor: "var(--accent-border)",
                          color: "var(--text-primary)",
                          boxShadow: "var(--shadow-xs)",
                        }
                      : {
                          backgroundColor: "var(--bg-surface)",
                          borderColor: "var(--border-default)",
                          color: "var(--text-primary)",
                          boxShadow: "var(--shadow-xs)",
                        }
                  }
                >
                  <div className="flex items-center justify-between gap-3 mb-0.5">
                    <span
                      className="text-[11px] font-semibold inline-flex items-center gap-1.5"
                      style={{ color: isOwn ? "var(--accent)" : "var(--text-primary)" }}
                    >
                      <span>{isOwn ? "You" : msg.sender_name}</span>
                      {msg.sender_role === "owner" && (
                        <span
                          className="rounded border px-1 py-0.5 text-[9px] uppercase tracking-wide"
                          style={{
                            backgroundColor: "var(--bg-surface)",
                            borderColor: "var(--border-default)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          Owner
                        </span>
                      )}
                    </span>
                    {profile.role === "owner" && (
                      <button
                        type="button"
                        onClick={() => handleDelete(msg.id)}
                        aria-label="Delete message"
                        className="p-0.5 rounded opacity-60 hover:opacity-100 tap-press"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {msg.message_type !== "text" && !resolvedMediaUrl && (
                    <div
                      className="my-1.5 rounded-xl border px-3 py-2.5 text-xs"
                      style={{
                        backgroundColor: "var(--bg-subtle)",
                        borderColor: "var(--border-default)",
                      }}
                    >
                      {mediaError ? (
                        <div className="flex flex-col gap-1.5">
                          <span className="font-medium" style={{ color: "var(--error-text)" }}>{mediaError}</span>
                          {msg.attachment_key && (
                            <button
                              type="button"
                              onClick={() => {
                                hapticLight();
                                void fetchSingleMedia(msg.attachment_key!, msg.id);
                              }}
                              className="self-start rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white tap-press"
                              style={{ backgroundColor: "var(--accent)" }}
                            >
                              Retry / फिर से कोशिश करें
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center gap-2" style={{ color: "var(--text-secondary)" }}>
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
                          <span>Loading media…</span>
                        </div>
                      )}
                    </div>
                  )}

                  {msg.message_type === "image" && resolvedMediaUrl && (
                    <div className="my-1.5">
                      <img
                        src={resolvedMediaUrl}
                        alt={msg.attachment_name ?? "Image"}
                        loading="lazy"
                        decoding="async"
                        className="max-h-64 rounded-xl object-cover border"
                        style={{ borderColor: "var(--border-default)" }}
                      />
                    </div>
                  )}

                  {msg.message_type === "document" && resolvedMediaUrl && (
                    <a
                      href={resolvedMediaUrl}
                      download={msg.attachment_name ?? "document"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="my-1.5 flex items-center gap-2.5 rounded-xl border px-3 py-2 tap-press"
                      style={{
                        backgroundColor: "var(--bg-subtle)",
                        borderColor: "var(--border-default)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <FileText className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{msg.attachment_name ?? "Document"}</p>
                        <p className="text-[10px] tabular-nums" style={{ color: "var(--text-secondary)" }}>
                          {formatBytes(msg.attachment_size)}
                        </p>
                      </div>
                    </a>
                  )}

                  {msg.message_type === "voice" && resolvedMediaUrl && (
                    <div className="my-1.5 flex flex-col gap-1.5">
                      <audio controls src={resolvedMediaUrl} className="h-9 max-w-[230px]" />
                      <div className="flex flex-wrap items-center gap-2 text-[10px]" style={{ color: "var(--text-secondary)" }}>
                        <span className="tabular-nums">
                          Audio uploaded{msg.voice_duration_ms ? ` • ${formatDuration(msg.voice_duration_ms)}` : ""}
                        </span>
                        {msg.transcript_status === "completed" && msg.ai_transcript && (
                          <button
                            type="button"
                            onClick={() => {
                              hapticSelection();
                              setExpandedTranscripts((prev) => ({
                                ...prev,
                                [msg.id]: !prev[msg.id],
                              }));
                            }}
                            className="font-semibold underline underline-offset-2"
                            style={{ color: "var(--accent)" }}
                          >
                            {expandedTranscripts[msg.id] ? "Hide Transcript" : "View Transcript"}
                          </button>
                        )}
                        {msg.transcript_status === "failed" && (
                          <button
                            type="button"
                            onClick={() => {
                              hapticLight();
                              void triggerAiProcessing(msg.id);
                            }}
                            className="rounded-full px-2 py-0.5 text-[10px] font-semibold text-white tap-press"
                            style={{ backgroundColor: "#dc2626" }}
                          >
                            Retry Transcription
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {msg.body && (
                    <p
                      className="text-[15px] whitespace-pre-wrap break-words leading-relaxed"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {msg.body}
                    </p>
                  )}

                  {msg.ai_transcript && (msg.message_type !== "voice" || expandedTranscripts[msg.id]) && (
                    <p
                      className="mt-1.5 rounded-lg border px-2.5 py-1.5 text-xs italic"
                      style={{
                        backgroundColor: "var(--bg-subtle)",
                        borderColor: "var(--border-default)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      “{msg.ai_transcript}”
                      {msg.transcript_language ? ` (${msg.transcript_language})` : ""}
                    </p>
                  )}

                  {msg.ai_status && msg.ai_status !== "idle" && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className="rounded-full border px-2 py-0.5 font-medium"
                        style={
                          msg.ai_status === "logged"
                            ? {
                                backgroundColor: "var(--success-bg)",
                                borderColor: "var(--success-border)",
                                color: "var(--success-text)",
                              }
                            : msg.ai_status === "needs_review"
                              ? {
                                  backgroundColor: "var(--warning-bg)",
                                  borderColor: "var(--warning-border)",
                                  color: "var(--warning-text)",
                                }
                              : msg.ai_status === "failed"
                                ? {
                                    backgroundColor: "var(--error-bg)",
                                    borderColor: "var(--error-border)",
                                    color: "var(--error-text)",
                                  }
                                : msg.ai_status === "ignored"
                                  ? {
                                      backgroundColor: "var(--bg-subtle)",
                                      borderColor: "var(--border-default)",
                                      color: "var(--text-secondary)",
                                    }
                                  : {
                                      backgroundColor: "var(--info-bg)",
                                      borderColor: "var(--info-border)",
                                      color: "var(--info-text)",
                                    }
                        }
                      >
                        {msg.ai_status === "logged"
                          ? `Recorded${msg.ai_category ? ` • ${msg.ai_category}` : ""}`
                          : msg.ai_status === "needs_review"
                            ? `Pending Info${msg.ai_category ? ` • ${msg.ai_category}` : ""}`
                            : msg.sheets_sync_status === "failed"
                              ? "Saved • Sync Failed"
                              : msg.ai_status === "failed"
                                ? msg.transcript_status === "failed"
                                  ? "Transcription Failed"
                                  : "AI Failed"
                                : msg.ai_status === "ignored"
                                  ? "Ignored"
                                  : msg.message_type === "voice" && msg.transcript_status !== "completed"
                                    ? "Transcribing…"
                                    : "Processing…"}
                      </span>
                      {msg.ai_status === "failed" && msg.transcript_status !== "failed" && (
                        <button
                          type="button"
                          onClick={() => {
                            hapticLight();
                            void triggerAiProcessing(msg.id);
                          }}
                          className="rounded-full px-2 py-0.5 text-[10px] font-semibold text-white tap-press"
                          style={{ backgroundColor: "#dc2626" }}
                        >
                          Retry AI
                        </button>
                      )}
                      {(msg.clarification_question || msg.ai_error) &&
                        (msg.ai_status === "needs_review" || msg.ai_status === "failed") && (
                          <span className="text-[10px] leading-snug" style={{ color: "var(--text-secondary)" }}>
                            {msg.clarification_question || msg.ai_error}
                          </span>
                        )}
                    </div>
                  )}

                  <div
                    className="mt-1 flex items-center justify-end gap-1 text-[10px] tabular-nums"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <span>{formatTime(msg.created_at)}</span>
                    {isOwn && (
                      <>
                        <span>• Sent</span>
                        <CheckCheck className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          });
        })()}
        {failedTexts.map((item) => (
          <div key={item.tempId} className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                hapticLight();
                void sendTextMessage(item.body, item.tempId);
              }}
              className="max-w-[85%] rounded-2xl rounded-tr-sm border px-4 py-2.5 text-left tap-press"
              style={{
                backgroundColor: "var(--error-bg)",
                borderColor: "var(--error-border)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <p className="text-[15px] whitespace-pre-wrap break-words" style={{ color: "var(--text-primary)" }}>
                {item.body}
              </p>
              <p className="mt-1 text-xs font-medium" style={{ color: "var(--error-text)" }}>
                Not sent — tap to retry
              </p>
            </button>
          </div>
        ))}
        <div ref={bottomRef} />
      </main>

      {uploading && (
        <div
          className="shrink-0 border-t px-4 py-1.5 flex items-center gap-2 text-xs font-medium anim-fade-in"
          style={{
            backgroundColor: "var(--accent-muted)",
            borderColor: "var(--accent-border)",
            color: "var(--accent)",
          }}
        >
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          <span>Uploading attachment…</span>
        </div>
      )}

      {errorBanner && (
        <div
          className="shrink-0 border-t px-4 py-2 flex items-center justify-between text-xs anim-fade-in"
          style={{
            backgroundColor: "var(--error-bg)",
            borderColor: "var(--error-border)",
            color: "var(--error-text)",
          }}
          role="alert"
        >
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner("")}
            aria-label="Dismiss error"
            className="ml-2 p-0.5 opacity-80 hover:opacity-100 tap-press"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Composer */}
      <footer
        className="shrink-0 surface-glass border-t px-3 pt-2.5 pb-[max(10px,env(safe-area-inset-bottom))]"
        style={{ borderColor: "var(--border-default)" }}
      >
        <div className="max-w-3xl mx-auto">
          {profile.role === "owner" && (
            <div
              className="mb-2 flex items-center gap-1 rounded-xl border p-1"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-default)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  if (ownerComposerMode !== "ai") hapticSelection();
                  setOwnerComposerMode("ai");
                  setErrorBanner("");
                }}
                className="flex-1 rounded-lg py-1.5 text-[11px] font-semibold tap-press"
                style={
                  ownerComposerMode === "ai"
                    ? {
                        backgroundColor: "var(--bg-surface)",
                        color: "var(--text-primary)",
                        boxShadow: "var(--shadow-xs)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                General AI Entry
              </button>
              <button
                type="button"
                onClick={() => {
                  if (ownerComposerMode !== "reply") hapticSelection();
                  setOwnerComposerMode("reply");
                  setErrorBanner("");
                }}
                className="flex-1 rounded-lg py-1.5 text-[11px] font-semibold tap-press"
                style={
                  ownerComposerMode === "reply"
                    ? {
                        backgroundColor: "var(--bg-surface)",
                        color: "var(--text-primary)",
                        boxShadow: "var(--shadow-xs)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                Reply to Staff
              </button>
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
            onChange={handleFileChange}
            className="hidden"
          />

          {recording ? (
            <div
              className="flex items-center justify-between gap-3 rounded-full px-4 py-2 border anim-scale-in"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--error-border)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <div
                className="flex items-center gap-2 text-sm font-medium tabular-nums"
                style={{ color: "var(--error-text)" }}
              >
                <span className="h-2.5 w-2.5 rounded-full animate-pulse" style={{ backgroundColor: "#dc2626" }} />
                <span>Recording {formatDuration(recordingMs)}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => stopRecording(true)}
                  aria-label="Cancel recording"
                  className="rounded-full px-3 py-1.5 text-xs font-medium tap-press"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => stopRecording(false)}
                  aria-label="Stop and send recording"
                  className="inline-flex items-center gap-1.5 rounded-full text-white px-3.5 py-1.5 text-xs font-semibold tap-press"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  <Square className="h-3 w-3 fill-current" />
                  Send
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSendText} className="flex items-center gap-2">
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  hapticLight();
                  fileInputRef.current?.click();
                }}
                title="Attach photo or document"
                aria-label="Attach photo or document"
                className="h-11 w-11 rounded-full flex items-center justify-center border disabled:opacity-50 shrink-0 tap-press hover:border-[var(--border-strong)]"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                  boxShadow: "var(--shadow-xs)",
                }}
              >
                <Paperclip className="h-5 w-5" />
              </button>

              <input
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Message लिखें / Type message…"
                disabled={sending}
                className="flex-1 h-11 rounded-full border px-4 text-[15px] outline-none transition-colors focus:border-[var(--accent)]"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />

              {text.trim().length > 0 ? (
                <button
                  type="submit"
                  disabled={sending}
                  aria-label="Send message"
                  className="h-11 w-11 rounded-full text-white flex items-center justify-center disabled:opacity-50 shrink-0 tap-press"
                  style={{
                    backgroundColor: "var(--accent)",
                    boxShadow: "var(--shadow-xs)",
                  }}
                >
                  {sending ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={sending}
                  onClick={startRecording}
                  aria-label="Record voice note"
                  className="h-11 w-11 rounded-full text-white flex items-center justify-center disabled:opacity-50 shrink-0 tap-press"
                  style={{
                    backgroundColor: "var(--accent)",
                    boxShadow: "var(--shadow-xs)",
                  }}
                >
                  {sending ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Mic className="h-5 w-5" />}
                </button>
              )}
            </form>
          )}
        </div>
      </footer>

      <ConfirmationDialog
        open={confirmSignOutOpen}
        title="Sign out of Innova Ops?"
        description={
          isOwner
            ? "You can sign back in anytime using your owner email and password."
            : "If you sign out on this phone, contact the owner to release your phone number before registering again."
        }
        confirmLabel="Sign Out"
        destructive
        onConfirm={() => {
          setConfirmSignOutOpen(false);
          void handleSignOut();
        }}
        onCancel={() => setConfirmSignOutOpen(false)}
      />

      <ConfirmationDialog
        open={Boolean(releaseTarget)}
        title="Release phone number?"
        description={
          releaseTarget
            ? `This will deactivate ${releaseTarget.full_name} (${releaseTarget.phone_number}) so they can register a new device with fresh approval. All old messages and AI records remain intact.`
            : ""
        }
        confirmLabel="Release Phone"
        destructive
        loading={Boolean(releaseTarget && releasingStaffId === releaseTarget.id)}
        onConfirm={() => {
          if (releaseTarget) void handleReleasePhoneNumber(releaseTarget);
        }}
        onCancel={() => setReleaseTarget(null)}
      />

      {toast && <Toast message={toast.message} tone={toast.tone} onDismiss={() => setToast(null)} />}
    </div>
  );
}
