import { describe, expect, it } from "vitest";
import {
  buildStaffMessageNotification,
  sendStaffMessagePushToOwners,
} from "./push";

describe("Innova Ops FCM Push Notifications", () => {
  it("builds privacy-safe notification text without exposing message body or amounts", () => {
    expect(buildStaffMessageNotification({ senderName: "Ramesh", messageType: "text" })).toEqual({
      title: "New message from Ramesh",
      body: "Sent a text message",
    });
    expect(buildStaffMessageNotification({ senderName: "Ramesh", messageType: "image" })).toEqual({
      title: "New message from Ramesh",
      body: "Sent an image",
    });
    expect(buildStaffMessageNotification({ senderName: "Ramesh", messageType: "document" })).toEqual({
      title: "New message from Ramesh",
      body: "Sent a document",
    });
    expect(buildStaffMessageNotification({ senderName: "Ramesh", messageType: "voice" })).toEqual({
      title: "New message from Ramesh",
      body: "Sent a voice note",
    });
  });

  it("ignores owner replies and owner general AI entries with zero FCM calls", async () => {
    let fcmCalls = 0;
    const mockFetch: typeof fetch = async (url) => {
      if (String(url).includes("fcm.googleapis.com")) {
        fcmCalls += 1;
        return new Response("{}", { status: 200 });
      }
      return new Response(
        JSON.stringify({
          fields: {
            sender_id: { stringValue: "owner-1" },
            sender_role: { stringValue: "owner" },
            sender_name: { stringValue: "Owner" },
            message_type: { stringValue: "text" },
          },
        }),
        { status: 200 },
      );
    };

    const res = await sendStaffMessagePushToOwners({
      projectId: "innova-ops-614b7",
      datastoreToken: "ds-tok",
      fcmToken: "fcm-tok",
      callerUid: "owner-1",
      callerRole: "owner",
      messageId: "owner-msg-1",
      fetchFn: mockFetch,
    });
    expect(res).toMatchObject({ ok: true, status: "ignored", sentCount: 0 });
    expect(fcmCalls).toBe(0);
  });

  it("prevents duplicate pushes via atomic push_dedup lock", async () => {
    let fcmCalls = 0;
    const mockFetch: typeof fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/ops_messages/")) {
        return new Response(
          JSON.stringify({
            fields: {
              sender_id: { stringValue: "staff-1" },
              sender_role: { stringValue: "staff" },
              sender_name: { stringValue: "Ramesh" },
              conversation_staff_id: { stringValue: "staff-1" },
              message_type: { stringValue: "voice" },
            },
          }),
          { status: 200 },
        );
      }
      if (s.includes(":commit") && init?.method === "POST") {
        return new Response(JSON.stringify({ error: { status: "ALREADY_EXISTS" } }), { status: 409 });
      }
      if (s.includes("fcm.googleapis.com")) {
        fcmCalls += 1;
        return new Response("{}", { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const res = await sendStaffMessagePushToOwners({
      projectId: "innova-ops-614b7",
      datastoreToken: "ds-tok",
      fcmToken: "fcm-tok",
      callerUid: "staff-1",
      callerRole: "staff",
      messageId: "msg-dup",
      fetchFn: mockFetch,
    });
    expect(res).toMatchObject({ ok: true, status: "already_sent", sentCount: 0 });
    expect(fcmCalls).toBe(0);
  });

  it("sends to multiple owner devices and prunes invalid/unregistered tokens", async () => {
    const deletedUrls: string[] = [];
    const sentTokens: string[] = [];
    const mockFetch: typeof fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/ops_messages/")) {
        return new Response(
          JSON.stringify({
            fields: {
              sender_id: { stringValue: "staff-1" },
              sender_role: { stringValue: "staff" },
              sender_name: { stringValue: "Ramesh" },
              conversation_staff_id: { stringValue: "staff-1" },
              message_type: { stringValue: "voice" },
            },
          }),
          { status: 200 },
        );
      }
      if (s.includes(":commit")) {
        return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
      }
      if (s.endsWith("/owner_devices")) {
        return new Response(
          JSON.stringify({
            documents: [
              {
                name: "projects/innova-ops-614b7/databases/(default)/documents/owner_devices/dev-1",
                fields: { fcm_token: { stringValue: "valid-token-1" } },
              },
              {
                name: "projects/innova-ops-614b7/databases/(default)/documents/owner_devices/dev-2",
                fields: { fcm_token: { stringValue: "expired-token-2" } },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (s.includes("fcm.googleapis.com")) {
        const body = JSON.parse(String(init?.body)) as { message: { token: string } };
        sentTokens.push(body.message.token);
        if (body.message.token === "expired-token-2") {
          return new Response(JSON.stringify({ error: { status: "NOT_FOUND", message: "UNREGISTERED" } }), { status: 404 });
        }
        return new Response(JSON.stringify({ name: "projects/innova-ops-614b7/messages/1" }), { status: 200 });
      }
      if (init?.method === "DELETE") {
        deletedUrls.push(s);
        return new Response("{}", { status: 200 });
      }
      return new Response("{}", { status: 500 });
    };

    const res = await sendStaffMessagePushToOwners({
      projectId: "innova-ops-614b7",
      datastoreToken: "ds-tok",
      fcmToken: "fcm-tok",
      callerUid: "staff-1",
      callerRole: "staff",
      messageId: "msg-multi",
      fetchFn: mockFetch,
    });
    expect(res).toEqual({
      ok: true,
      status: "sent",
      sentCount: 1,
      failedCount: 1,
      prunedTokens: 1,
    });
    expect(sentTokens.sort()).toEqual(["expired-token-2", "valid-token-1"]);
    expect(deletedUrls).toHaveLength(1);
    expect(deletedUrls[0]).toContain("/owner_devices/dev-2");
  });

  it("blocks a staff member from triggering push notifications for another staff member's message", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          fields: {
            sender_id: { stringValue: "staff-B" },
            sender_role: { stringValue: "staff" },
            sender_name: { stringValue: "Staff B" },
            conversation_staff_id: { stringValue: "staff-B" },
            message_type: { stringValue: "text" },
          },
        }),
        { status: 200 },
      );

    const res = await sendStaffMessagePushToOwners({
      projectId: "innova-ops-614b7",
      datastoreToken: "ds-tok",
      fcmToken: "fcm-tok",
      callerUid: "staff-A",
      callerRole: "staff",
      messageId: "msg-other",
      fetchFn: mockFetch,
    });
    expect(res).toMatchObject({ ok: false, status: 403 });
  });
});
