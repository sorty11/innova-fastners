import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { App as CapacitorApp } from "@capacitor/app";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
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
  Lock,
  LogOut,
  MessageSquare,
  Mic,
  Paperclip,
  Send,
  ShieldCheck,
  Square,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from "lucide-react";


type FirebaseChatMessage = {
  id: string;
  sender_id: string;
  sender_name: string;
  sender_role: "owner" | "staff";
  message_type: "text" | "image" | "document" | "voice";
  body: string | null;
  attachment_key?: string | null;
  attachment_url: string | null;
  attachment_name: string | null;
  attachment_size: number | null;
  voice_duration_ms: number | null;
  created_at: Timestamp | null;
};

type PendingStaffRequest = StaffProfile & {
  approval_status?: string;
  created_at?: Timestamp | null;
};

function formatTime(ts: Timestamp | null): string {
  if (!ts) return "";
  try {
    return ts.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "0:00";
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, "0")}`;
}

export default function App() {
  const [initializing, setInitializing] = useState(true);
  const [profile, setProfile] = useState<StaffProfile | null>(null);
  const [messages, setMessages] = useState<FirebaseChatMessage[]>([]);
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({});
  const activeMediaFetchesRef = useRef<Set<string>>(new Set());
  const mediaUrlsRef = useRef<Record<string, string>>({});
  const [realtimeStatus, setRealtimeStatus] = useState<"connecting" | "connected" | "offline">("connecting");
  const [pendingRequests, setPendingRequests] = useState<PendingStaffRequest[]>([]);
  const [showRequests, setShowRequests] = useState(false);
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);

  // Login / Signup state
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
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

  const scrollToBottom = useCallback(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  // Native Android setup: StatusBar, SplashScreen, Hardware Back Button
  useEffect(() => {
    StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
    StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
    StatusBar.setBackgroundColor({ color: "#0F172A" }).catch(() => {});
    SplashScreen.hide().catch(() => {});

    const backListener = CapacitorApp.addListener("backButton", ({ canGoBack }) => {
      if (canGoBack) {
        window.history.back();
      } else {
        CapacitorApp.exitApp();
      }
    });

    return () => {
      void backListener.then((l) => l.remove());
    };
  }, []);

  // Firebase Auth listener + staff profile check
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setProfile(null);
        setMessages([]);
        setInitializing(false);
        return;
      }

      try {
        const snap = await getDoc(doc(db, "staff_profiles", user.uid));
        if (!snap.exists()) {
          await signOut(auth);
          setProfile(null);
          setAuthError("Access denied: No Innova Ops staff profile found.");
          setInitializing(false);
          return;
        }

        const data = snap.data() as StaffProfile & { approval_status?: string };
        if (!data.is_active || data.approval_status !== "approved") {
          await signOut(auth);
          setProfile(null);
          setAuthError("Your account is waiting for owner approval. / आपका खाता मंज़ूरी के लिए लंबित है।");
          setInitializing(false);
          return;
        }

        setProfile(data);
        setAuthError("");
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : "Failed to verify staff profile.");
      } finally {
        setInitializing(false);
      }
    });

    return () => unsub();
  }, []);

  // Firestore real-time messages listener
  useEffect(() => {
    if (!profile) return;

    const q = query(
      collection(db, "ops_messages"),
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
        setTimeout(scrollToBottom, 50);
      },
      (err) => {
        setRealtimeStatus("offline");
        setErrorBanner(err.message || "Unable to load messages.");
      },
    );

    return () => unsub();
  }, [profile, scrollToBottom]);

  // Owner-only real-time listener for pending staff requests
  useEffect(() => {
    if (!profile || profile.role !== "owner") {
      setPendingRequests([]);
      return;
    }

    const q = query(
      collection(db, "staff_profiles"),
      where("approval_status", "==", "pending"),
    );

    const unsub = onSnapshot(q, (snapshot) => {
      const list: PendingStaffRequest[] = snapshot.docs.map((d) => ({
        ...(d.data() as PendingStaffRequest),
        id: d.id,
      }));
      setPendingRequests(list);
    });

    return () => unsub();
  }, [profile]);

  // Revoke created object URLs on unmount
  useEffect(() => {
    return () => {
      Object.values(mediaUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
      mediaUrlsRef.current = {};
    };
  }, []);

  const fetchSingleMedia = useCallback(async (key: string, providedToken?: string) => {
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

      const res = await fetch(`${MEDIA_API_URL}/media?key=${encodeURIComponent(key)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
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

    const missingKeys = Array.from(
      new Set(
        messages
          .map((m) => m.attachment_key)
          .filter(
            (key): key is string =>
              Boolean(key) &&
              !mediaUrlsRef.current[key!] &&
              !activeMediaFetchesRef.current.has(key!) &&
              !mediaErrors[key!],
          ),
      ),
    );

    if (missingKeys.length === 0) return;

    let cancelled = false;
    async function loadBatch() {
      const user = auth.currentUser;
      if (!user || cancelled) return;
      try {
        const token = await user.getIdToken();
        if (cancelled) return;
        await Promise.allSettled(missingKeys.map((key) => fetchSingleMedia(key, token)));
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
    const trimmedEmail = email.trim().toLowerCase();

    if (!trimmedName) {
      setAuthError("Please enter your full name. / कृपया अपना पूरा नाम लिखें।");
      return;
    }
    if (password.length < 6) {
      setAuthError("Password must be at least 6 characters. / पासवर्ड कम से कम 6 अक्षर का होना चाहिए।");
      return;
    }
    if (password !== confirmPassword) {
      setAuthError("Passwords do not match. / पासवर्ड मेल नहीं खाते।");
      return;
    }

    setLoginLoading(true);
    try {
      const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
      await setDoc(doc(db, "staff_profiles", cred.user.uid), {
        id: cred.user.uid,
        email: trimmedEmail,
        full_name: trimmedName,
        role: "staff",
        is_active: false,
        approval_status: "pending",
        created_at: serverTimestamp(),
      });
      await signOut(auth);
      setFullName("");
      setPassword("");
      setConfirmPassword("");
      setAuthMode("login");
      setAuthNotice("Account created. Please wait for owner approval.");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Signup failed.");
    } finally {
      setLoginLoading(false);
    }
  }

  async function sendTextMessage(trimmed: string, retryTempId?: string) {
    if (!trimmed || !profile) return;
    setErrorBanner("");
    setSending(true);
    try {
      await addDoc(collection(db, "ops_messages"), {
        sender_id: profile.id,
        sender_name: profile.full_name,
        sender_role: profile.role,
        message_type: "text",
        body: trimmed,
        attachment_url: null,
        attachment_name: null,
        attachment_size: null,
        voice_duration_ms: null,
        created_at: serverTimestamp(),
      });
      if (retryTempId) {
        setFailedTexts((prev) => prev.filter((item) => item.tempId !== retryTempId));
      } else {
        setText("");
      }
      setTimeout(scrollToBottom, 30);
    } catch {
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

      await addDoc(collection(db, "ops_messages"), {
        sender_id: profile.id,
        sender_name: profile.full_name,
        sender_role: profile.role,
        message_type: validation.kind,
        body: null,
        attachment_key: uploadJson.key,
        attachment_url: null,
        attachment_name: fileName,
        attachment_size: file.size,
        voice_duration_ms: voiceDurationMs ?? null,
        created_at: serverTimestamp(),
      });
      setTimeout(scrollToBottom, 30);
    } catch (err) {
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
      recordTimerRef.current = window.setInterval(() => {
        setRecordingMs(Date.now() - recordStartRef.current);
      }, 250);
      recorder.start();
    } catch {
      setErrorBanner("Microphone permission denied or unavailable.");
    }
  }

  function stopRecording(cancel = false) {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;
    if (cancel) audioChunksRef.current = [];
    if (recorder.state !== "inactive") recorder.stop();
  }

  async function handleDelete(messageId: string) {
    try {
      await deleteDoc(doc(db, "ops_messages", messageId));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to delete message.");
    }
  }

  async function handleSignOut() {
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
    } catch (err) {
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
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to reject staff.");
    } finally {
      setProcessingRequestId(null);
    }
  }

  if (initializing) {
    return (
      <div className="h-dvh bg-[#0F172A] text-white flex items-center justify-center">
        <div className="flex items-center gap-2 text-sm text-slate-300">
          <LoaderCircle className="h-5 w-5 animate-spin text-emerald-400" />
          <span>Starting Innova Ops…</span>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="min-h-dvh bg-[#0F172A] text-white flex flex-col justify-center px-5 py-8">
        <div className="mx-auto w-full max-w-sm">
          <div className="flex items-center gap-3 mb-6">
            <div className="h-12 w-12 rounded-2xl bg-emerald-600/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
              <MessageSquare className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">Innova Ops</h1>
              <p className="text-xs text-slate-400">Internal Staff Group Chat</p>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-xl">
            <div className="flex rounded-xl bg-slate-950 p-1 mb-5 border border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setAuthMode("login");
                  setAuthError("");
                  setAuthNotice("");
                }}
                className={`flex-1 py-2 text-sm font-medium rounded-lg transition-colors ${
                  authMode === "login" ? "bg-emerald-600 text-white" : "text-slate-400"
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode("signup");
                  setAuthError("");
                  setAuthNotice("");
                }}
                className={`flex-1 py-2 text-sm font-medium rounded-lg transition-colors ${
                  authMode === "signup" ? "bg-emerald-600 text-white" : "text-slate-400"
                }`}
              >
                Create Account
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs text-emerald-400 font-medium mb-4">
              <ShieldCheck className="h-4 w-4" />
              <span>{authMode === "login" ? "Invited & approved staff only" : "Requires owner approval"}</span>
            </div>

            {authError && (
              <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                {authError}
              </div>
            )}

            {authNotice && (
              <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                {authNotice}
              </div>
            )}

            {authMode === "login" ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Work Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@innovafasteners.com"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-3 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Password</label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-3 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loginLoading}
                  className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-base font-semibold h-12 flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {loginLoading ? (
                    <LoaderCircle className="h-5 w-5 animate-spin" />
                  ) : (
                    <>
                      <Lock className="h-4 w-4" />
                      <span>Sign In / लॉग इन करें</span>
                    </>
                  )}
                </button>
              </form>
            ) : (
              <form onSubmit={handleSignup} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Full Name / पूरा नाम</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ramesh Kumar"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Work Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@innovafasteners.com"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Password</label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Confirm Password</label>
                  <input
                    type="password"
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loginLoading}
                  className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-base font-semibold h-12 flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {loginLoading ? (
                    <LoaderCircle className="h-5 w-5 animate-spin" />
                  ) : (
                    <span>Create Account / नया खाता बनाएं</span>
                  )}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-dvh flex flex-col bg-[#ECE5DD] text-slate-900">
      {/* Header */}
      <header className="shrink-0 bg-[#0F172A] text-white px-4 pt-[max(12px,env(safe-area-inset-top))] pb-3 border-b border-slate-800 space-y-2.5">
        {/* Row 1: Brand on left, Sign Out on right */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-emerald-600 flex items-center justify-center shrink-0">
              <MessageSquare className="h-5 w-5 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-semibold text-base truncate">Innova Ops</h1>
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    realtimeStatus === "connected"
                      ? "bg-emerald-400"
                      : realtimeStatus === "connecting"
                        ? "bg-amber-400"
                        : "bg-red-400"
                  }`}
                />
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                {profile.full_name} ({profile.role})
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 shrink-0 min-h-[40px]"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </button>
        </div>

        {/* Row 2 (Owner only): Full-width Staff Requests button */}
        {profile.role === "owner" && (
          <button
            type="button"
            onClick={() => setShowRequests(true)}
            className="w-full min-h-[48px] rounded-xl border border-emerald-500/40 bg-emerald-600/20 hover:bg-emerald-600/30 px-4 py-2.5 flex items-center justify-between text-sm font-semibold text-emerald-100"
          >
            <span className="inline-flex items-center gap-2">
              <Users className="h-4 w-4 text-emerald-400" />
              <span>Staff Requests / नए स्टाफ अनुरोध</span>
            </span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                pendingRequests.length > 0
                  ? "bg-red-500 text-white"
                  : "bg-slate-800 text-slate-300"
              }`}
            >
              {pendingRequests.length}
            </span>
          </button>
        )}
      </header>

      {/* Owner Staff Requests Modal */}
      {showRequests && profile.role === "owner" && (
        <div className="fixed inset-0 z-50 bg-[#0F172A] text-white flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
          <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold">Staff Requests / नए स्टाफ अनुरोध</h2>
              <p className="text-xs text-slate-400">Approve or reject new staff accounts</p>
            </div>
            <button
              type="button"
              onClick={() => setShowRequests(false)}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium"
            >
              Close / बंद करें
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {pendingRequests.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 px-4">
                <Users className="h-10 w-10 mb-2 opacity-40" />
                <p className="text-base font-medium">No pending requests</p>
                <p className="text-xs mt-1">कोई नया अनुरोध लंबित नहीं है।</p>
              </div>
            ) : (
              pendingRequests.map((req) => (
                <div
                  key={req.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3"
                >
                  <div>
                    <p className="text-base font-semibold text-white">{req.full_name}</p>
                    <p className="text-sm text-slate-300">{req.email}</p>
                    {req.created_at && (
                      <p className="text-xs text-slate-400 mt-1">
                        Requested: {req.created_at.toDate().toLocaleDateString()}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-3">
                    <button
                      type="button"
                      disabled={processingRequestId === req.id}
                      onClick={() => void handleApproveRequest(req.id)}
                      className="flex-1 h-12 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <UserCheck className="h-4 w-4" />
                      <span>Approve / मंज़ूर करें</span>
                    </button>
                    <button
                      type="button"
                      disabled={processingRequestId === req.id}
                      onClick={() => void handleRejectRequest(req.id)}
                      className="flex-1 h-12 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <UserX className="h-4 w-4" />
                      <span>Reject / अस्वीकार करें</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Messages */}
      <main className="flex-1 overflow-y-auto px-3 py-4 space-y-2.5">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-slate-500 px-4">
            <MessageSquare className="h-8 w-8 mb-2 opacity-40" />
            <p className="text-sm font-medium">No messages yet in Innova Ops</p>
            <p className="text-xs mt-1">Send a text, photo, document, or voice note.</p>
          </div>
        ) : (
          messages.map((msg) => {
            const isOwn = msg.sender_id === profile.id;
            const resolvedMediaUrl = msg.attachment_key
              ? mediaUrls[msg.attachment_key]
              : msg.attachment_url;
            const mediaError = msg.attachment_key ? mediaErrors[msg.attachment_key] : undefined;

            return (
              <div key={msg.id} className={`flex ${isOwn ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2 shadow-sm ${
                    isOwn
                      ? "bg-[#D9FDD3] text-slate-900 rounded-tr-sm"
                      : "bg-white text-slate-900 rounded-tl-sm"
                  }`}
                >
                  <div className="flex items-center justify-between gap-3 mb-0.5">
                    <span className="text-[11px] font-semibold text-emerald-800">
                      {isOwn ? "You" : msg.sender_name}
                      {msg.sender_role === "owner" && (
                        <span className="ml-1.5 rounded bg-slate-900/10 px-1 py-0.5 text-[9px] uppercase text-slate-700">
                          Owner
                        </span>
                      )}
                    </span>
                    {profile.role === "owner" && (
                      <button
                        type="button"
                        onClick={() => handleDelete(msg.id)}
                        className="text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {msg.message_type !== "text" && !resolvedMediaUrl && (
                    <div className="my-1.5 rounded-lg border border-black/10 bg-black/5 px-3 py-2.5 text-xs">
                      {mediaError ? (
                        <div className="flex flex-col gap-1.5">
                          <span className="text-red-700 font-medium">{mediaError}</span>
                          {msg.attachment_key && (
                            <button
                              type="button"
                              onClick={() => void fetchSingleMedia(msg.attachment_key!)}
                              className="self-start rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                            >
                              Retry / फिर से कोशिश करें
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 text-slate-600">
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                          <span>Loading media…</span>
                        </div>
                      )}
                    </div>
                  )}

                  {msg.message_type === "image" && resolvedMediaUrl && (
                    <div className="my-1">
                      <img
                        src={resolvedMediaUrl}
                        alt={msg.attachment_name ?? "Image"}
                        className="max-h-64 rounded-lg object-cover border border-black/10"
                      />
                    </div>
                  )}

                  {msg.message_type === "document" && resolvedMediaUrl && (
                    <a
                      href={resolvedMediaUrl}
                      download={msg.attachment_name ?? "document"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="my-1 flex items-center gap-2.5 rounded-lg border border-black/10 bg-black/5 px-3 py-2"
                    >
                      <FileText className="h-5 w-5 text-emerald-700 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{msg.attachment_name ?? "Document"}</p>
                        <p className="text-[10px] text-slate-500">{formatBytes(msg.attachment_size)}</p>
                      </div>
                    </a>
                  )}

                  {msg.message_type === "voice" && resolvedMediaUrl && (
                    <div className="my-1 flex flex-col gap-1">
                      <audio controls src={resolvedMediaUrl} className="h-9 max-w-[230px]" />
                      {msg.voice_duration_ms ? (
                        <span className="text-[10px] text-slate-500">
                          Voice note • {formatDuration(msg.voice_duration_ms)}
                        </span>
                      ) : null}
                    </div>
                  )}

                  {msg.body && <p className="text-base whitespace-pre-wrap break-words leading-relaxed">{msg.body}</p>}

                  <div className="mt-1 flex items-center justify-end gap-1 text-[11px] text-slate-600">
                    <span>{formatTime(msg.created_at)}</span>
                    {isOwn && (
                      <>
                        <span>• Sent</span>
                        <CheckCheck className="h-3.5 w-3.5 text-sky-600" />
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
        {failedTexts.map((item) => (
          <div key={item.tempId} className="flex justify-end">
            <button
              type="button"
              onClick={() => void sendTextMessage(item.body, item.tempId)}
              className="max-w-[85%] rounded-2xl rounded-tr-sm bg-red-100 border border-red-300 px-4 py-2.5 text-left shadow-sm"
            >
              <p className="text-base text-slate-900 whitespace-pre-wrap break-words">{item.body}</p>
              <p className="mt-1 text-xs font-medium text-red-700">Not sent — tap to retry</p>
            </button>
          </div>
        ))}
        <div ref={bottomRef} />
      </main>

      {uploading && (
        <div className="shrink-0 bg-emerald-50 border-t border-emerald-200 px-4 py-1.5 flex items-center gap-2 text-xs text-emerald-800">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          <span>Uploading attachment…</span>
        </div>
      )}

      {errorBanner && (
        <div className="shrink-0 bg-red-50 border-t border-red-200 px-4 py-2 flex items-center justify-between text-xs text-red-700">
          <span>{errorBanner}</span>
          <button type="button" onClick={() => setErrorBanner("")} className="ml-2 text-red-500">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Composer */}
      <footer className="shrink-0 bg-[#F0F2F5] border-t border-slate-200 px-3 pt-2.5 pb-[max(10px,env(safe-area-inset-bottom))]">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
          onChange={handleFileChange}
          className="hidden"
        />

        {recording ? (
          <div className="flex items-center justify-between gap-3 bg-white rounded-full px-4 py-2 border border-red-200">
            <div className="flex items-center gap-2 text-sm text-red-600 font-medium">
              <span className="h-2.5 w-2.5 rounded-full bg-red-600 animate-pulse" />
              <span>Recording {formatDuration(recordingMs)}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => stopRecording(true)}
                className="rounded-full px-3 py-1.5 text-xs text-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => stopRecording(false)}
                className="inline-flex items-center gap-1 rounded-full bg-emerald-600 text-white px-3.5 py-1.5 text-xs font-medium"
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
              onClick={() => fileInputRef.current?.click()}
              title="Attach photo or document"
              className="h-12 w-12 rounded-full flex items-center justify-center text-slate-700 bg-white border border-slate-300 disabled:opacity-50 shrink-0"
            >
              <Paperclip className="h-5 w-5" />
            </button>

            <input
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Message लिखें / Type message…"
              disabled={sending}
              className="flex-1 rounded-full border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
            />

            {text.trim().length > 0 ? (
              <button
                type="submit"
                disabled={sending}
                className="h-12 w-12 rounded-full bg-emerald-600 text-white flex items-center justify-center disabled:opacity-50 shrink-0"
              >
                {sending ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
              </button>
            ) : (
              <button
                type="button"
                disabled={sending}
                onClick={startRecording}
                className="h-12 w-12 rounded-full bg-emerald-600 text-white flex items-center justify-center disabled:opacity-50 shrink-0"
              >
                {sending ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Mic className="h-6 w-6" />}
              </button>
            )}
          </form>
        )}
      </footer>
    </div>
  );
}
