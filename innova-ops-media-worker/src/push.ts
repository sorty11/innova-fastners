export type FcmMessageType = "text" | "image" | "document" | "voice";

export type PushNotifyResult =
  | {
      ok: true;
      status: "sent" | "ignored" | "already_sent" | "no_devices";
      sentCount: number;
      failedCount: number;
      prunedTokens: number;
      reason?: string;
    }
  | { ok: false; status: 400 | 403 | 404 | 502; error: string };

export function buildStaffMessageNotification(params: {
  senderName: string;
  messageType: string;
}): { title: string; body: string } {
  const safeSender = params.senderName.trim() || "Staff member";
  const type = params.messageType.trim().toLowerCase();
  const body =
    type === "voice"
      ? "Sent a voice note"
      : type === "image"
        ? "Sent an image"
        : type === "document"
          ? "Sent a document"
          : "Sent a text message";
  return {
    title: `New message from ${safeSender}`,
    body,
  };
}

function isInvalidTokenError(status: number, bodyText: string): boolean {
  if (status === 404) return true;
  if (
    bodyText.includes("UNREGISTERED") ||
    bodyText.includes("SENDER_ID_MISMATCH") ||
    bodyText.includes("registration token is not a valid FCM registration token")
  ) {
    return true;
  }
  return false;
}

export async function claimPushDedupLock(params: {
  projectId: string;
  accessToken: string;
  messageId: string;
  nowIso?: string;
  fetchFn?: typeof fetch;
}): Promise<{ claimed: boolean; conflict?: boolean }> {
  const fetchImpl = params.fetchFn ?? fetch;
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
            name: `${baseDoc}/push_dedup/${params.messageId}`,
            fields: {
              message_id: { stringValue: params.messageId },
              created_at: { timestampValue: nowIso },
            },
          },
        },
      ],
    }),
  });

  if (res.status === 409 || res.status === 400) {
    const text = await res.text().catch(() => "");
    if (res.status === 409 || text.includes("ALREADY_EXISTS") || text.includes("exists")) {
      return { claimed: false, conflict: true };
    }
  }
  if (!res.ok) {
    throw new Error(`Push dedup lock failed (${res.status})`);
  }
  return { claimed: true };
}

export async function sendStaffMessagePushToOwners(params: {
  projectId: string;
  datastoreToken: string;
  fcmToken: string;
  callerUid: string;
  callerRole: "owner" | "staff";
  messageId: string;
  nowIso?: string;
  fetchFn?: typeof fetch;
}): Promise<PushNotifyResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const messageId = params.messageId.trim();
  if (!messageId) {
    return { ok: false, status: 400, error: "Missing messageId." };
  }

  const baseDoc = `projects/${params.projectId}/databases/(default)/documents`;

  // 1. Independently load and verify the Firestore message.
  const msgRes = await fetchImpl(`https://firestore.googleapis.com/v1/${baseDoc}/ops_messages/${encodeURIComponent(messageId)}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${params.datastoreToken}` },
  });
  if (msgRes.status === 404) {
    return { ok: false, status: 404, error: "Message not found." };
  }
  if (!msgRes.ok) {
    return { ok: false, status: 502, error: `Failed to read message (${msgRes.status}).` };
  }

  const msgDoc = (await msgRes.json()) as {
    fields?: {
      sender_id?: { stringValue?: string };
      sender_name?: { stringValue?: string };
      sender_role?: { stringValue?: string };
      conversation_staff_id?: { stringValue?: string; nullValue?: unknown };
      message_type?: { stringValue?: string };
    };
  };

  const senderId = msgDoc.fields?.sender_id?.stringValue ?? "";
  const senderRole = msgDoc.fields?.sender_role?.stringValue ?? "";
  const senderName = msgDoc.fields?.sender_name?.stringValue ?? "Staff";
  const conversationStaffId = msgDoc.fields?.conversation_staff_id?.stringValue ?? "";
  const messageType = msgDoc.fields?.message_type?.stringValue ?? "text";

  // Never notify for owner replies or general owner AI entries.
  if (senderRole !== "staff" || !conversationStaffId) {
    console.log(JSON.stringify({ event: "push_result", status: "ignored", sentCount: 0, failedCount: 0, prunedTokens: 0 }));
    return {
      ok: true,
      status: "ignored",
      sentCount: 0,
      failedCount: 0,
      prunedTokens: 0,
      reason: "not_staff_message",
    };
  }

  // Prevent a staff user from triggering notifications for someone else's message.
  if (params.callerRole !== "owner" && senderId !== params.callerUid) {
    console.log(JSON.stringify({ event: "push_error", status: 403, errorStatus: "SENDER_MISMATCH" }));
    return { ok: false, status: 403, error: "Forbidden: message sender mismatch." };
  }

  // 2. Claim atomic deduplication lock so retries never send duplicate pushes.
  const lock = await claimPushDedupLock({
    projectId: params.projectId,
    accessToken: params.datastoreToken,
    messageId,
    nowIso: params.nowIso,
    fetchFn: fetchImpl,
  });
  if (!lock.claimed) {
    console.log(JSON.stringify({ event: "push_result", status: "already_sent", sentCount: 0, failedCount: 0, prunedTokens: 0 }));
    return {
      ok: true,
      status: "already_sent",
      sentCount: 0,
      failedCount: 0,
      prunedTokens: 0,
    };
  }

  // 3. List registered owner devices.
  const devicesRes = await fetchImpl(`https://firestore.googleapis.com/v1/${baseDoc}/owner_devices`, {
    method: "GET",
    headers: { Authorization: `Bearer ${params.datastoreToken}` },
  });
  if (!devicesRes.ok) {
    console.log(JSON.stringify({ event: "push_error", status: devicesRes.status, errorStatus: "OWNER_DEVICES_READ_FAILED" }));
    return { ok: false, status: 502, error: `Failed to list owner devices (${devicesRes.status}).` };
  }

  const devicesJson = (await devicesRes.json()) as {
    documents?: Array<{
      name?: string;
      fields?: {
        fcm_token?: { stringValue?: string };
      };
    }>;
  };

  const targets = (devicesJson.documents ?? [])
    .map((d) => ({
      name: d.name ?? "",
      token: d.fields?.fcm_token?.stringValue?.trim() ?? "",
    }))
    .filter((d) => Boolean(d.token && d.name));

  if (targets.length === 0) {
    console.log(JSON.stringify({ event: "push_result", status: "no_devices", sentCount: 0, failedCount: 0, prunedTokens: 0 }));
    return {
      ok: true,
      status: "no_devices",
      sentCount: 0,
      failedCount: 0,
      prunedTokens: 0,
    };
  }

  // 4. Send privacy-safe FCM HTTP v1 notification to every owner device.
  const { title, body } = buildStaffMessageNotification({ senderName, messageType });
  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(params.projectId)}/messages:send`;

  let sentCount = 0;
  let failedCount = 0;
  let prunedTokens = 0;

  await Promise.allSettled(
    targets.map(async (target) => {
      const sendRes = await fetchImpl(fcmUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.fcmToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token: target.token,
            notification: { title, body },
            data: {
              messageId,
              conversationStaffId,
              senderName,
              messageType,
            },
            android: {
              priority: "HIGH",
              notification: {
                sound: "default",
              },
            },
          },
        }),
      });

      if (sendRes.ok) {
        sentCount += 1;
        return;
      }

      failedCount += 1;
      const errText = await sendRes.text().catch(() => "");
      let errorStatus = "FCM_ERROR";
      try {
        const parsed = JSON.parse(errText) as { error?: { status?: string } };
        if (parsed.error?.status && /^[A-Z0-9_]+$/.test(parsed.error.status)) {
          errorStatus = parsed.error.status;
        }
      } catch {
        errorStatus = "FCM_ERROR";
      }
      console.log(JSON.stringify({ event: "push_fcm_failure", fcmStatus: sendRes.status, errorStatus }));
      if (isInvalidTokenError(sendRes.status, errText)) {
        const delRes = await fetchImpl(`https://firestore.googleapis.com/v1/${target.name}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${params.datastoreToken}` },
        }).catch(() => null);
        if (delRes?.ok) prunedTokens += 1;
      }
    }),
  );

  console.log(JSON.stringify({ event: "push_result", status: "sent", sentCount, failedCount, prunedTokens }));
  return {
    ok: true,
    status: "sent",
    sentCount,
    failedCount,
    prunedTokens,
  };
}
