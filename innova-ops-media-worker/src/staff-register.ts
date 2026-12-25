export function normalizeIndianPhone(input: string): string | null {
  const digits = input.replace(/[^\d+]/g, "");
  let raw = digits;
  if (raw.startsWith("+91")) raw = raw.slice(3);
  else if (raw.startsWith("91") && raw.length === 12) raw = raw.slice(2);
  else if (raw.startsWith("0") && raw.length === 11) raw = raw.slice(1);
  else if (raw.startsWith("+")) return null;

  if (!/^[6-9]\d{9}$/.test(raw)) return null;
  return `+91${raw}`;
}

export type StaffRegisterResult =
  | { ok: true; phone: string; uid: string }
  | { ok: false; status: 400 | 409 | 502; error: string };

export async function registerPendingStaffAtomically(params: {
  projectId: string;
  accessToken: string;
  uid: string;
  fullName: string;
  phoneNumber: string;
  nowIso?: string;
  fetchFn?: typeof fetch;
}): Promise<StaffRegisterResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const trimmedName = params.fullName.trim();
  if (trimmedName.length < 2 || trimmedName.length > 80) {
    return {
      ok: false,
      status: 400,
      error: "Please enter a valid full name. / कृपया सही पूरा नाम लिखें।",
    };
  }

  const normalizedPhone = normalizeIndianPhone(params.phoneNumber);
  if (!normalizedPhone) {
    return {
      ok: false,
      status: 400,
      error: "Please enter a valid 10-digit Indian phone number (+91). / कृपया सही मोबाइल नंबर लिखें।",
    };
  }

  const phoneKey = normalizedPhone.slice(1); // e.g. 919876543210
  const nowIso = params.nowIso ?? new Date().toISOString();
  const baseDoc = `projects/${params.projectId}/databases/(default)/documents`;
  const commitUrl = `https://firestore.googleapis.com/v1/${baseDoc}:commit`;

  const res = await fetchImpl(commitUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      writes: [
        {
          currentDocument: { exists: false },
          update: {
            name: `${baseDoc}/phone_registry/${phoneKey}`,
            fields: {
              uid: { stringValue: params.uid },
              created_at: { timestampValue: nowIso },
            },
          },
        },
        {
          currentDocument: { exists: false },
          update: {
            name: `${baseDoc}/staff_profiles/${params.uid}`,
            fields: {
              id: { stringValue: params.uid },
              full_name: { stringValue: trimmedName },
              phone_number: { stringValue: normalizedPhone },
              email: { stringValue: "" },
              role: { stringValue: "staff" },
              is_active: { booleanValue: false },
              approval_status: { stringValue: "pending" },
              created_at: { timestampValue: nowIso },
            },
          },
        },
      ],
    }),
  });

  if (res.status === 409 || res.status === 400) {
    const bodyText = await res.text().catch(() => "");
    if (bodyText.includes("ALREADY_EXISTS") || res.status === 409 || bodyText.includes("exists")) {
      return {
        ok: false,
        status: 409,
        error: "This phone number is already registered. Ask the owner to release it if you changed phones. / यह नंबर पहले से रजिस्टर है।",
      };
    }
  }

  if (!res.ok) {
    return {
      ok: false,
      status: 502,
      error: `Registration failed (${res.status}). Please try again.`,
    };
  }

  return { ok: true, phone: normalizedPhone, uid: params.uid };
}

const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_REQUESTS = 5;
const rateBuckets = new Map<string, number[]>();

export function checkRegisterRateLimit(
  key: string,
  nowMs: number = Date.now(),
  maxRequests: number = RATE_MAX_REQUESTS,
  windowMs: number = RATE_WINDOW_MS,
): { allowed: boolean; retryAfterSec: number } {
  const cutoff = nowMs - windowMs;
  const recent = (rateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    rateBuckets.set(key, recent);
    return { allowed: false, retryAfterSec };
  }
  recent.push(nowMs);
  rateBuckets.set(key, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function resetRegisterRateLimitsForTest(): void {
  rateBuckets.clear();
}

export type ReleasePhoneResult =
  | { ok: true; staffUid: string; phone: string }
  | { ok: false; status: 400 | 404 | 409 | 502; error: string };

export async function releaseStaffPhoneAtomically(params: {
  projectId: string;
  accessToken: string;
  staffUid: string;
  phoneNumber: string;
  nowIso?: string;
  fetchFn?: typeof fetch;
}): Promise<ReleasePhoneResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const staffUid = params.staffUid.trim();
  if (!staffUid) {
    return { ok: false, status: 400, error: "Missing staffUid." };
  }

  const normalizedPhone = normalizeIndianPhone(params.phoneNumber);
  if (!normalizedPhone) {
    return { ok: false, status: 400, error: "Invalid phone number." };
  }

  const phoneKey = normalizedPhone.slice(1);
  const nowIso = params.nowIso ?? new Date().toISOString();
  const baseDoc = `projects/${params.projectId}/databases/(default)/documents`;
  const registryUrl = `https://firestore.googleapis.com/v1/${baseDoc}/phone_registry/${phoneKey}`;

  // 1. Read phone_registry/{phoneKey} first to verify UID ownership and capture updateTime.
  const getRes = await fetchImpl(registryUrl, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
    },
  });

  if (getRes.status === 404) {
    return {
      ok: false,
      status: 404,
      error: "Phone registry entry not found. Nothing was modified.",
    };
  }
  if (!getRes.ok) {
    return {
      ok: false,
      status: 502,
      error: "Failed to verify phone registry.",
    };
  }

  const registryDoc = (await getRes.json().catch(() => null)) as {
    fields?: { uid?: { stringValue?: string } };
    updateTime?: string;
  } | null;

  const ownerUid = registryDoc?.fields?.uid?.stringValue;
  const capturedUpdateTime = registryDoc?.updateTime;

  if (!ownerUid || ownerUid !== staffUid) {
    return {
      ok: false,
      status: 409,
      error: "Phone number does not belong to this staff account. Nothing was modified.",
    };
  }
  if (!capturedUpdateTime) {
    return {
      ok: false,
      status: 502,
      error: "Missing registry updateTime precondition. Nothing was modified.",
    };
  }

  // 2. Atomically deactivate the staff profile and delete phone_registry ONLY if updateTime still matches.
  const commitUrl = `https://firestore.googleapis.com/v1/${baseDoc}:commit`;
  const res = await fetchImpl(commitUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      writes: [
        {
          updateMask: {
            fieldPaths: ["is_active", "approval_status", "phone_released_at"],
          },
          update: {
            name: `${baseDoc}/staff_profiles/${staffUid}`,
            fields: {
              is_active: { booleanValue: false },
              approval_status: { stringValue: "released" },
              phone_released_at: { timestampValue: nowIso },
            },
          },
        },
        {
          currentDocument: { updateTime: capturedUpdateTime },
          delete: `${baseDoc}/phone_registry/${phoneKey}`,
        },
      ],
    }),
  });

  if (res.status === 409 || res.status === 400) {
    const bodyText = await res.text().catch(() => "");
    if (
      res.status === 409 ||
      bodyText.includes("FAILED_PRECONDITION") ||
      bodyText.includes("ABORTED")
    ) {
      return {
        ok: false,
        status: 409,
        error: "Phone registry changed concurrently. Please refresh and retry.",
      };
    }
  }

  if (!res.ok) {
    return {
      ok: false,
      status: 502,
      error: "Failed to release phone number.",
    };
  }

  return { ok: true, staffUid, phone: normalizedPhone };
}
