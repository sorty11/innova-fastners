import { describe, expect, it } from "vitest";
import type { AiExtractionResult } from "./ai";
import { evaluateOwnerAlert, resolveAlertThresholds } from "./alerts";
import {
  applyDirectionAndCategoryRules,
  findAndResolvePendingGeneralContext,
  mergePendingGeneralClarification,
} from "./classification";
import { normalizeTranscriptWithVocabulary } from "./vocabulary";
import { validateExtractionForSheet } from "./validation";

describe("Innova Ops Autonomous Bookkeeping — Vocabulary & Blinkit Regression", () => {
  it("normalizes 'Blinkit order 315 rupaye' and preserves exact amount", () => {
    const res = normalizeTranscriptWithVocabulary("Blinkit order 315 rupaye");
    expect(res.rawTranscript).toBe("Blinkit order 315 rupaye");
    expect(res.normalizedTranscript).toBe("Blinkit order 315 rupaye");
    expect(res.entityUncertain).toBe(false);
    expect(res.clarificationQuestion).toBeNull();
  });

  it("fixes phonetic 'blink it' / 'blinket' without guessing raw 'blanket'", () => {
    const phonetic = normalizeTranscriptWithVocabulary("blink it order 315 rupaye");
    expect(phonetic.rawTranscript).toBe("blink it order 315 rupaye");
    expect(phonetic.normalizedTranscript).toBe("Blinkit order 315 rupaye");
    expect(phonetic.entityUncertain).toBe(false);
    expect(phonetic.corrections.length).toBe(1);
    expect(phonetic.corrections[0]).toMatchObject({ from: "blink it", to: "Blinkit" });
  });

  it("flags ambiguous 'blanket order 315 rupaye' for staff clarification instead of silently replacing", () => {
    const amb = normalizeTranscriptWithVocabulary("blanket order 315 rupaye");
    expect(amb.rawTranscript).toBe("blanket order 315 rupaye");
    expect(amb.normalizedTranscript).toBe("blanket order 315 rupaye"); // NOT globally replaced!
    expect(amb.entityUncertain).toBe(true);
    expect(amb.uncertainEntities).toContain("blanket_vs_blinkit");
    expect(amb.clarificationQuestion).toContain("Blinkit");
    expect(amb.clarificationQuestion).toContain("315");
  });

  it("preserves literal 'blanket' when textile/product context is explicit", () => {
    const cotton = normalizeTranscriptWithVocabulary("cotton blanket order 315 rupaye 2 pcs");
    expect(cotton.normalizedTranscript).toBe("cotton blanket order 315 rupaye 2 pcs");
    expect(cotton.entityUncertain).toBe(false);
    expect(cotton.corrections).toHaveLength(0);
  });

  it("corrects 'blanket' to 'Blinkit' when explicit marketplace/delivery context is present", () => {
    const delivery = normalizeTranscriptWithVocabulary("blanket delivery app order 315 rupaye");
    expect(delivery.rawTranscript).toBe("blanket delivery app order 315 rupaye");
    expect(delivery.normalizedTranscript).toBe("Blinkit delivery app order 315 rupaye");
    expect(delivery.entityUncertain).toBe(false);
  });

  it("handles Blinkit payment received and similar Indian brand/product names in Hinglish/Marathi", () => {
    const pmt = normalizeTranscriptWithVocabulary("blinket payment received 315 rupaye phone pay ne mile");
    expect(pmt.normalizedTranscript).toBe("Blinkit payment received 315 rupaye PhonePe ne mile");
    expect(pmt.entityUncertain).toBe(false);

    const marathi = normalizeTranscriptWithVocabulary("zep to ani flip card order 500 रुपये मिळाले");
    expect(marathi.normalizedTranscript).toBe("Zepto ani Flipkart order 500 रुपये मिळाले");
    expect(marathi.entityUncertain).toBe(false);

    const factory = normalizeTranscriptWithVocabulary("dry wall screw fevi col 1200 rupaye");
    expect(factory.normalizedTranscript).toBe("drywall screw Fevicol 1200 rupaye");
    expect(factory.entityUncertain).toBe(false);
  });
});

describe("Innova Ops Owner Red Alert System", () => {
  const baseExpense: AiExtractionResult = {
    category: "Expense",
    transcript: "diesel 500 rupaye",
    summary: "Diesel ₹500",
    confidence: 0.95,
    missing_or_uncertain_fields: [],
    extracted: {
      date: "2026-12-26",
      description: "Diesel",
      total_amount: 500,
    },
  };

  it("returns lightweight info alert for ordinary valid transactions", () => {
    expect(validateExtractionForSheet(baseExpense)).toEqual({ valid: true });
    expect(evaluateOwnerAlert({ extraction: baseExpense })).toEqual({
      alertLevel: "info",
      alertType: "recorded",
      alertReason: null,
    });
  });

  it("raises red alert for unusually large transactions using configurable thresholds", () => {
    const thresholds = resolveAlertThresholds({ ALERT_LARGE_TX_THRESHOLD: "10000" });
    const big: AiExtractionResult = {
      ...baseExpense,
      extracted: { date: "2026-12-26", description: "Wire coil", total_amount: 25000 },
    };
    expect(evaluateOwnerAlert({ extraction: big, thresholds })).toMatchObject({
      alertLevel: "red",
      alertType: "large_transaction",
    });
  });

  it("raises red alert for Sheets sync failure, persistence failure, duplicate conflict, and negative values", () => {
    expect(evaluateOwnerAlert({ extraction: baseExpense, sheetsSyncFailed: true })).toMatchObject({
      alertLevel: "red",
      alertType: "sheets_write_failed",
    });
    expect(evaluateOwnerAlert({ extraction: baseExpense, persistenceFailed: true })).toMatchObject({
      alertLevel: "red",
      alertType: "persistence_failed",
    });
    expect(evaluateOwnerAlert({ extraction: baseExpense, duplicateConflict: true })).toMatchObject({
      alertLevel: "red",
      alertType: "duplicate_conflict",
    });
    const neg: AiExtractionResult = {
      ...baseExpense,
      extracted: { date: "2026-12-26", description: "Refund", total_amount: -500 },
    };
    expect(evaluateOwnerAlert({ extraction: neg })).toMatchObject({
      alertLevel: "red",
      alertType: "suspicious_value",
    });
  });

  it("returns warning (not red alert) for ambiguous entity awaiting staff clarification", () => {
    expect(evaluateOwnerAlert({ extraction: baseExpense, entityUncertain: true })).toMatchObject({
      alertLevel: "warning",
      alertType: "entity_uncertain",
    });
  });

  it("returns none for casual general_chat", () => {
    const chat: AiExtractionResult = {
      category: "general_chat",
      transcript: "good morning",
      summary: "Greeting",
      confidence: 0.99,
      missing_or_uncertain_fields: [],
      extracted: {},
    };
    expect(evaluateOwnerAlert({ extraction: chat })).toEqual({
      alertLevel: "none",
      alertType: null,
      alertReason: null,
    });
  });
});

describe("Innova Ops Transaction Direction & Category Classification", () => {
  it("classifies 'Blinkit order 315 rupaye' as OUTGOING Expense even if AI initially guessed Sales", () => {
    const aiGuessedSales: AiExtractionResult = {
      category: "Sales",
      transcript: "Blinkit order 315 rupaye",
      summary: "Blinkit order",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: { date: "2026-12-26", total_amount: 315 },
    };
    const res = applyDirectionAndCategoryRules("Blinkit order 315 rupaye", aiGuessedSales);
    expect(res.needsDirectionClarification).toBe(false);
    expect(res.extraction.category).toBe("Expense");
    expect(res.extraction.direction).toBe("OUTGOING");
    expect(res.extraction.extracted).toMatchObject({
      total_amount: 315,
      merchant: "Blinkit",
      direction: "OUTGOING",
      description: "Blinkit order",
    });
  });

  it("classifies 'Blinkit pe 315 gaye' as OUTGOING Expense", () => {
    const res = applyDirectionAndCategoryRules("Blinkit pe 315 gaye", {
      category: "Expense",
      transcript: "Blinkit pe 315 gaye",
      summary: "Blinkit 315",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: { date: "2026-12-26", total_amount: 315 },
    });
    expect(res.extraction.category).toBe("Expense");
    expect(res.extraction.direction).toBe("OUTGOING");
    expect(res.extraction.extracted.total_amount).toBe(315);
  });

  it("classifies 'Customer se 315 mile' as INCOMING PAYMENT_RECEIVED", () => {
    const res = applyDirectionAndCategoryRules("Customer se 315 mile", {
      category: "Sales",
      transcript: "Customer se 315 mile",
      summary: "Customer payment 315",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: { date: "2026-12-26", amount_received: 315 },
    });
    expect(res.extraction.category).toBe("PAYMENT_RECEIVED");
    expect(res.extraction.direction).toBe("INCOMING");
    expect(res.extraction.extracted.amount_received).toBe(315);
  });

  it("classifies 'Customer ko 315 ka maal diya' as Sales (OUTGOING_GOODS)", () => {
    const res = applyDirectionAndCategoryRules("Customer ko 315 ka maal diya", {
      category: "Sales",
      transcript: "Customer ko 315 ka maal diya",
      summary: "Sold goods to customer",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: { date: "2026-12-26", total_amount: 315 },
    });
    expect(res.extraction.category).toBe("Sales");
    expect(res.extraction.direction).toBe("OUTGOING_GOODS");
  });

  it("classifies 'Factory ke liye raw material 5000 ka kharida' as Purchase (OUTGOING)", () => {
    const res = applyDirectionAndCategoryRules("Factory ke liye raw material 5000 ka kharida", {
      category: "Expense",
      transcript: "Factory ke liye raw material 5000 ka kharida",
      summary: "Raw material purchase",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: { date: "2026-12-26", total_amount: 5000 },
    });
    expect(res.extraction.category).toBe("Purchase");
    expect(res.extraction.direction).toBe("OUTGOING");
    expect(res.extraction.extracted.total_amount).toBe(5000);
  });

  it("classifies 'Supplier ko 5000 diye' as OUTGOING Expense (never PAYMENT_RECEIVED)", () => {
    const res = applyDirectionAndCategoryRules("Supplier ko 5000 diye", {
      category: "PAYMENT_RECEIVED",
      transcript: "Supplier ko 5000 diye",
      summary: "Supplier payment",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: { date: "2026-12-26", total_amount: 5000 },
    });
    expect(res.extraction.category).toBe("Expense");
    expect(res.extraction.direction).toBe("OUTGOING");
    expect(res.extraction.extracted.amount_received).toBeNull();
  });

  it("asks for clarification when 'order' has no customer or marketplace cues, and preserves original category on merge", () => {
    const amb = applyDirectionAndCategoryRules("order 315 rupaye", {
      category: "Sales",
      transcript: "order 315 rupaye",
      summary: "Order 315",
      confidence: 0.6,
      missing_or_uncertain_fields: [],
      extracted: { date: null, total_amount: 315 },
    });
    expect(amb.needsDirectionClarification).toBe(true);
    expect(amb.extraction.direction).toBe("AMBIGUOUS");

    // Merging a clarification reply preserves the original pending category and existing fields
    const merged = mergePendingGeneralClarification({
      pending: {
        category: "Expense",
        transcript: "Blinkit order 315 rupaye",
        summary: "Blinkit order — ₹315",
        confidence: 0.9,
        missing_or_uncertain_fields: ["date"],
        extracted: { date: null, total_amount: 315, merchant: "Blinkit", description: "Blinkit order" },
      },
      reply: {
        category: "general_chat",
        transcript: "2026-12-26",
        summary: "Date reply",
        confidence: 0.9,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-12-26" },
      },
    });
    expect(merged.category).toBe("Expense");
    expect(merged.missing_or_uncertain_fields).toEqual([]);
    expect(merged.extracted).toMatchObject({
      date: "2026-12-26",
      total_amount: 315,
      merchant: "Blinkit",
      description: "Blinkit order",
    });
  });
});

describe("Innova Ops General pending_info Clarification Resolver (E2E)", () => {
  const nowMs = Date.parse("2026-12-26T13:30:00.000Z");

  function makeFirestoreDoc(params: {
    id: string;
    senderId: string;
    convId: string | null;
    createdIso: string;
    category: string;
    summary: string;
    missingFields: string[];
    extracted: Record<string, unknown>;
  }) {
    const encodeVal = (v: unknown): Record<string, unknown> => {
      if (v === null || v === undefined) return { nullValue: null };
      if (typeof v === "string") return { stringValue: v };
      if (typeof v === "number") return { doubleValue: v };
      if (typeof v === "boolean") return { booleanValue: v };
      if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeVal) } };
      if (typeof v === "object") {
        const fields: Record<string, unknown> = {};
        for (const [k, fv] of Object.entries(v as Record<string, unknown>)) {
          fields[k] = encodeVal(fv);
        }
        return { mapValue: { fields } };
      }
      return { stringValue: String(v) };
    };

    return {
      document: {
        name: `projects/p/databases/(default)/documents/ops_messages/${params.id}`,
        fields: {
          sender_id: { stringValue: params.senderId },
          conversation_staff_id: params.convId ? { stringValue: params.convId } : { nullValue: null },
          created_at: { timestampValue: params.createdIso },
          ai_status: { stringValue: "needs_review" },
          ai_category: { stringValue: params.category },
          ai_extracted: encodeVal({
            category: params.category,
            summary: params.summary,
            confidence: 0.9,
            missing_or_uncertain_fields: params.missingFields,
            extracted: params.extracted,
          }),
        },
      },
    };
  }

  function makeMockFetch(
    replySender: string,
    replyConv: string | null,
    docs: ReturnType<typeof makeFirestoreDoc>[],
  ): typeof fetch {
    return async (url) => {
      const u = String(url);
      if (u.includes(":runQuery")) {
        return new Response(JSON.stringify(docs), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          fields: {
            sender_id: { stringValue: replySender },
            conversation_staff_id: replyConv ? { stringValue: replyConv } : { nullValue: null },
          },
        }),
        { status: 200 },
      );
    };
  }

  it("resolves ambiguous 'blanket order 315 rupaye' when staff replies 'Blinkit' and preserves Expense + ₹315", async () => {
    const pendingDoc = makeFirestoreDoc({
      id: "msg-blinkit-1",
      senderId: "staff-1",
      convId: "staff-1",
      createdIso: "2026-12-26T13:25:00.000Z",
      category: "Expense",
      summary: "blanket order 315",
      missingFields: ["blanket_vs_blinkit"],
      extracted: {
        date: "2026-12-26",
        total_amount: 315,
        description: "blanket order",
      },
    });
    const res = await findAndResolvePendingGeneralContext({
      projectId: "p",
      accessToken: "tok",
      currentMessageId: "reply-1",
      replyText: "Blinkit",
      replyExtraction: {
        category: "general_chat",
        transcript: "Blinkit",
        summary: "Blinkit",
        confidence: 0.9,
        missing_or_uncertain_fields: [],
        extracted: {},
      },
      nowMs,
      fetchFn: makeMockFetch("staff-1", "staff-1", [pendingDoc]),
    });
    expect(res.status).toBe("resolved");
    if (res.status === "resolved") {
      expect(res.originalMessageId).toBe("msg-blinkit-1");
      expect(res.mergedExtraction.category).toBe("Expense");
      expect(res.mergedExtraction.missing_or_uncertain_fields).toEqual([]);
      expect(res.mergedExtraction.extracted).toMatchObject({
        date: "2026-12-26",
        total_amount: 315,
        merchant: "Blinkit",
        description: "Blinkit order",
        direction: "OUTGOING",
      });
    }
  });

  it("resolves multiple missing fields progressively (still_incomplete -> resolved) on the same original message ID", async () => {
    // Turn 1 -> missing BOTH entity disambiguation AND date
    const pendingTurn1 = makeFirestoreDoc({
      id: "msg-multi-1",
      senderId: "staff-1",
      convId: "staff-1",
      createdIso: "2026-12-26T13:20:00.000Z",
      category: "Expense",
      summary: "blanket order 315",
      missingFields: ["blanket_vs_blinkit", "date"],
      extracted: { date: null, total_amount: 315, description: "blanket order" },
    });

    // Turn 2 -> staff replies "Blinkit" (date is STILL missing!)
    const step2 = await findAndResolvePendingGeneralContext({
      projectId: "p",
      accessToken: "tok",
      currentMessageId: "reply-2",
      replyText: "Blinkit",
      replyExtraction: {
        category: "general_chat",
        transcript: "Blinkit",
        summary: "Blinkit",
        confidence: 0.9,
        missing_or_uncertain_fields: [],
        extracted: {},
      },
      nowMs,
      fetchFn: makeMockFetch("staff-1", "staff-1", [pendingTurn1]),
    });
    expect(step2.status).toBe("still_incomplete");
    if (step2.status === "still_incomplete") {
      expect(step2.originalMessageId).toBe("msg-multi-1");
      expect(step2.mergedExtraction.category).toBe("Expense");
      expect(step2.mergedExtraction.extracted.merchant).toBe("Blinkit");
      expect(step2.mergedExtraction.missing_or_uncertain_fields).toEqual(["date"]);

      // Turn 3 -> staff supplies date "2026-12-26"
      const pendingTurn2 = makeFirestoreDoc({
        id: "msg-multi-1",
        senderId: "staff-1",
        convId: "staff-1",
        createdIso: "2026-12-26T13:20:00.000Z",
        category: "Expense",
        summary: step2.mergedExtraction.summary,
        missingFields: step2.mergedExtraction.missing_or_uncertain_fields,
        extracted: step2.mergedExtraction.extracted,
      });
      const step3 = await findAndResolvePendingGeneralContext({
        projectId: "p",
        accessToken: "tok",
        currentMessageId: "reply-3",
        replyText: "2026-12-26",
        replyExtraction: {
          category: "general_chat",
          transcript: "2026-12-26",
          summary: "Date reply",
          confidence: 0.95,
          missing_or_uncertain_fields: [],
          extracted: { date: "2026-12-26" },
        },
        nowMs,
        fetchFn: makeMockFetch("staff-1", "staff-1", [pendingTurn2]),
      });
      expect(step3.status).toBe("resolved");
      if (step3.status === "resolved") {
        expect(step3.originalMessageId).toBe("msg-multi-1");
        expect(step3.mergedExtraction.category).toBe("Expense");
        expect(step3.mergedExtraction.extracted).toMatchObject({
          date: "2026-12-26",
          total_amount: 315,
          merchant: "Blinkit",
          description: "Blinkit order",
        });
      }
    }
  });

  it("never merges across wrong sender, wrong conversation, expired window, or multiple ambiguous pending entries", async () => {
    const validDoc = makeFirestoreDoc({
      id: "orig-1",
      senderId: "staff-1",
      convId: "staff-1",
      createdIso: "2026-12-26T13:25:00.000Z",
      category: "Expense",
      summary: "Pending 1",
      missingFields: ["date"],
      extracted: { date: null, total_amount: 315, description: "Blinkit order" },
    });
    const expiredDoc = makeFirestoreDoc({
      id: "orig-old",
      senderId: "staff-1",
      convId: "staff-1",
      createdIso: "2026-12-26T12:00:00.000Z", // > 15 min
      category: "Expense",
      summary: "Expired",
      missingFields: ["date"],
      extracted: { date: null, total_amount: 315, description: "Blinkit order" },
    });
    const secondValidDoc = makeFirestoreDoc({
      id: "orig-2",
      senderId: "staff-1",
      convId: "staff-1",
      createdIso: "2026-12-26T13:26:00.000Z",
      category: "Expense",
      summary: "Pending 2",
      missingFields: ["date"],
      extracted: { date: null, total_amount: 500, description: "Diesel" },
    });
    const reply = {
      category: "general_chat" as const,
      transcript: "2026-12-26",
      summary: "Date",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: { date: "2026-12-26" },
    };

    // Wrong sender
    const wrongSender = await findAndResolvePendingGeneralContext({
      projectId: "p",
      accessToken: "tok",
      currentMessageId: "r-1",
      replyExtraction: reply,
      nowMs,
      fetchFn: makeMockFetch("staff-2", "staff-1", [validDoc]),
    });
    expect(wrongSender).toEqual({ status: "none" });

    // Wrong conversation (owner General AIEntry null vs staff-1)
    const wrongConv = await findAndResolvePendingGeneralContext({
      projectId: "p",
      accessToken: "tok",
      currentMessageId: "r-2",
      replyExtraction: reply,
      nowMs,
      fetchFn: makeMockFetch("staff-1", null, [validDoc]),
    });
    expect(wrongConv).toEqual({ status: "none" });

    // Expired
    const expired = await findAndResolvePendingGeneralContext({
      projectId: "p",
      accessToken: "tok",
      currentMessageId: "r-3",
      replyExtraction: reply,
      nowMs,
      fetchFn: makeMockFetch("staff-1", "staff-1", [expiredDoc]),
    });
    expect(expired).toEqual({ status: "none" });

    // Ambiguous (multiple unresolved entries)
    const ambiguous = await findAndResolvePendingGeneralContext({
      projectId: "p",
      accessToken: "tok",
      currentMessageId: "r-4",
      replyExtraction: reply,
      nowMs,
      fetchFn: makeMockFetch("staff-1", "staff-1", [validDoc, secondValidDoc]),
    });
    expect(ambiguous.status).toBe("ambiguous");
  });

  it("sends query-level compositeFilter (ai_status, sender_id, conversation_staff_id incl. null) ordered by created_at DESC", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    const mockFetch: typeof fetch = async (url, init) => {
      const u = String(url);
      if (u.includes(":runQuery")) {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          fields: {
            sender_id: { stringValue: "owner-uid" },
            conversation_staff_id: { nullValue: null },
          },
        }),
        { status: 200 },
      );
    };

    const res = await findAndResolvePendingGeneralContext({
      projectId: "innova-ops-614b7",
      accessToken: "tok",
      currentMessageId: "owner-reply-1",
      replyExtraction: {
        category: "general_chat",
        transcript: "Blinkit",
        summary: "Blinkit",
        confidence: 0.9,
        missing_or_uncertain_fields: [],
        extracted: {},
      },
      nowMs,
      fetchFn: mockFetch,
    });

    expect(res).toEqual({ status: "none" });
    expect(capturedBody).toBeDefined();
    const sq = capturedBody!.structuredQuery as Record<string, unknown>;
    expect(sq.orderBy).toEqual([{ field: { fieldPath: "created_at" }, direction: "DESCENDING" }]);
    expect(sq.where).toEqual({
      compositeFilter: {
        op: "AND",
        filters: [
          { fieldFilter: { field: { fieldPath: "ai_status" }, op: "EQUAL", value: { stringValue: "needs_review" } } },
          { fieldFilter: { field: { fieldPath: "sender_id" }, op: "EQUAL", value: { stringValue: "owner-uid" } } },
          { fieldFilter: { field: { fieldPath: "conversation_staff_id" }, op: "EQUAL", value: { nullValue: null } } },
        ],
      },
    });
  });

  it("HTTP integration: POST /ai/process full lifecycle (pending_info -> clarification -> Expense write -> idempotency -> Sheets fail recovery)", async () => {
    const worker = (await import("./index")).default;
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const jwk = publicKey.export({ format: "jwk" });
    const b64u = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const nowSec = Math.floor(Date.now() / 1000);
    const unsigned = `${b64u({ alg: "RS256", kid: "k1" })}.${b64u({
      iss: "https://securetoken.google.com/innova-ops-614b7",
      aud: "innova-ops-614b7",
      sub: "owner-uid",
      exp: nowSec + 3600,
      firebase: { sign_in_provider: "password" },
    })}`;
    const idToken = `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
    const serviceAccountJson = JSON.stringify({
      client_email: "sa@test.iam.gserviceaccount.com",
      private_key: pem,
    });

    const recentIso = new Date().toISOString();
    const messages = new Map<string, Record<string, unknown>>([
      [
        "msg-1",
        {
          sender_id: { stringValue: "owner-uid" },
          sender_role: { stringValue: "owner" },
          conversation_staff_id: { nullValue: null },
          recipient_id: { nullValue: null },
          message_type: { stringValue: "text" },
          body: { stringValue: "blanket order 315 rupaye" },
          ai_status: { stringValue: "processing" },
          created_at: { timestampValue: recentIso },
        },
      ],
      [
        "msg-2",
        {
          sender_id: { stringValue: "owner-uid" },
          sender_role: { stringValue: "owner" },
          conversation_staff_id: { nullValue: null },
          recipient_id: { nullValue: null },
          message_type: { stringValue: "text" },
          body: { stringValue: "Blinkit" },
          ai_status: { stringValue: "processing" },
          created_at: { timestampValue: recentIso },
        },
      ],
      [
        "msg-3",
        {
          sender_id: { stringValue: "owner-uid" },
          sender_role: { stringValue: "owner" },
          conversation_staff_id: { nullValue: null },
          recipient_id: { nullValue: null },
          message_type: { stringValue: "text" },
          body: { stringValue: "Blinkit order 315 rupaye" },
          ai_status: { stringValue: "processing" },
          created_at: { timestampValue: recentIso },
        },
      ],
    ]);
    const ledger = new Map<string, Record<string, unknown>>();
    let sheetAppendCount = 0;
    let forceSheetsFailure = false;

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

      // Firebase JWKS
      if (url.includes("jwk")) {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "RS256", use: "sig" }] }), { status: 200 });
      }
      // Google OAuth token
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "mock-g-tok", expires_in: 3600 }), { status: 200 });
      }
      // Gemini extraction
      if (url.includes("generativelanguage.googleapis.com")) {
        const bodyStr = String(init?.body ?? "");
        const replyPayload = bodyStr.includes("blanket order 315 rupaye")
          ? {
              category: "Expense",
              transcript: "blanket order 315 rupaye",
              summary: "blanket order 315",
              confidence: 0.9,
              missing_or_uncertain_fields: [],
              extracted: { date: "2026-12-26", description: "blanket order", total_amount: 315 },
            }
          : bodyStr.includes("Blinkit order 315 rupaye")
            ? {
                category: "Sales", // intentionally wrong — direction guard must override to Expense!
                transcript: "Blinkit order 315 rupaye",
                summary: "Blinkit order 315",
                confidence: 0.95,
                missing_or_uncertain_fields: [],
                extracted: { date: "2026-12-26", description: "Blinkit order", total_amount: 315 },
              }
            : {
                category: "general_chat",
                transcript: "Blinkit",
                summary: "Blinkit",
                confidence: 0.9,
                missing_or_uncertain_fields: [],
                extracted: {},
              };
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(replyPayload) }] } }] }),
          { status: 200 },
        );
      }
      // Google Sheets metadata + values + batchUpdate
      if (url.includes("sheets.googleapis.com")) {
        if (forceSheetsFailure) {
          return new Response("Sheets outage", { status: 500 });
        }
        if (url.includes("fields=sheets")) {
          return new Response(
            JSON.stringify({
              sheets: [{ properties: { title: "Expense", gridProperties: { rowCount: 50, columnCount: 10 } }, merges: [] }],
            }),
            { status: 200 },
          );
        }
        if ((init?.method === "POST" || init?.method === "PUT") && url.includes("/values")) {
          sheetAppendCount += 1;
          return new Response(JSON.stringify({ totalUpdatedCells: 3 }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            values: [
              ["DEC 2026"],
              ["Sr", "Date", "Description", "Expense Amount", "Source", "Fund Amount"],
            ],
          }),
          { status: 200 },
        );
      }
      // Firestore staff_profiles
      if (url.includes("/staff_profiles/")) {
        return new Response(
          JSON.stringify({
            fields: {
              role: { stringValue: "owner" },
              is_active: { booleanValue: true },
              approval_status: { stringValue: "approved" },
            },
          }),
          { status: 200 },
        );
      }
      // Firestore ai_ledger
      if (url.includes("/ai_ledger/")) {
        const key = decodeURIComponent(url.split("/ai_ledger/")[1].split("?")[0]);
        if (!init?.method || init.method === "GET") {
          const doc = ledger.get(key);
          return doc
            ? new Response(JSON.stringify({ fields: doc }), { status: 200 })
            : new Response("not found", { status: 404 });
        }
        const parsed = JSON.parse(String(init.body)) as { fields: Record<string, unknown> };
        ledger.set(key, { ...(ledger.get(key) ?? {}), ...parsed.fields });
        return new Response(JSON.stringify({ fields: ledger.get(key) }), { status: 200 });
      }
      // Firestore :commit (acquireAiProcessingLock)
      if (url.includes(":commit")) {
        return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
      }
      // Firestore :runQuery
      if (url.includes(":runQuery")) {
        const docs: Array<{ document: { name: string; fields: Record<string, unknown> } }> = [];
        for (const [id, fields] of messages.entries()) {
          if ((fields.ai_status as { stringValue?: string } | undefined)?.stringValue === "needs_review") {
            docs.push({
              document: {
                name: `projects/innova-ops-614b7/databases/(default)/documents/ops_messages/${id}`,
                fields,
              },
            });
          }
        }
        return new Response(JSON.stringify(docs), { status: 200 });
      }
      // Firestore ops_messages GET / PATCH
      if (url.includes("/ops_messages/")) {
        const id = decodeURIComponent(url.split("/ops_messages/")[1].split("?")[0]);
        if (!init?.method || init.method === "GET") {
          const doc = messages.get(id);
          return doc
            ? new Response(JSON.stringify({ updateTime: recentIso, fields: doc }), { status: 200 })
            : new Response("not found", { status: 404 });
        }
        const parsed = JSON.parse(String(init.body)) as { fields: Record<string, unknown> };
        messages.set(id, { ...(messages.get(id) ?? {}), ...parsed.fields });
        return new Response(JSON.stringify({ fields: messages.get(id) }), { status: 200 });
      }
      return new Response("unexpected url: " + url, { status: 500 });
    };

    const env = {
      FIREBASE_PROJECT_ID: "innova-ops-614b7",
      SUPABASE_BUCKET: "ops-chat-media",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test",
      GEMINI_API_KEY: "test-gemini",
      GOOGLE_SPREADSHEET_ID: "dup-sheet-id",
      GOOGLE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    };

    const postProcess = (messageId: string) =>
      worker.fetch(
        new Request("https://worker.test/ai/process", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ messageId }),
        }),
        env,
      );

    try {
      // 1. Incomplete General AI Entry -> saved as pending_info, NOT synced to Sheets
      const r1 = await postProcess("msg-1");
      expect(r1.status).toBe(200);
      const b1 = (await r1.json()) as Record<string, unknown>;
      expect(b1.status).toBe("needs_review");
      expect(ledger.get("ops_msg_msg-1")?.status).toEqual({ stringValue: "pending_info" });
      expect(messages.get("msg-1")?.sheets_sync_status).toEqual({ stringValue: "pending_info" });
      expect(sheetAppendCount).toBe(0);

      // 2. Clarification reply "Blinkit" -> resolves msg-1, writes ONCE to Expense tab, preserves ₹315
      const r2 = await postProcess("msg-2");
      expect(r2.status).toBe(200);
      const b2 = (await r2.json()) as Record<string, unknown>;
      expect(b2.status).toBe("logged");
      expect(b2.resolvedOriginalMessageId).toBe("msg-1");
      expect(sheetAppendCount).toBe(1);
      expect(ledger.get("ops_msg_msg-1")?.status).toEqual({ stringValue: "written" });
      expect(messages.get("msg-1")?.ai_status).toEqual({ stringValue: "logged" });
      expect(messages.get("msg-1")?.ai_category).toEqual({ stringValue: "Expense" });
      expect(messages.get("msg-1")?.sheets_sync_status).toEqual({ stringValue: "synced" });
      expect(messages.get("msg-2")?.ai_status).toEqual({ stringValue: "ignored" });

      // 3. Duplicate retry of msg-1 -> idempotent, zero extra Sheet writes
      const rRetry = await postProcess("msg-1");
      expect(rRetry.status).toBe(200);
      const bRetry = (await rRetry.json()) as Record<string, unknown>;
      expect(bRetry.idempotent).toBe(true);
      expect(sheetAppendCount).toBe(1);

      // 4. Sheets failure on msg-3 -> returns 502, marks sync_failed + red alert (NEVER synced), then recovers on retry
      forceSheetsFailure = true;
      const rFail = await postProcess("msg-3");
      expect(rFail.status).toBe(502);
      expect(ledger.get("ops_msg_msg-3")?.status).toEqual({ stringValue: "sync_failed" });
      expect(messages.get("msg-3")?.sheets_sync_status).toEqual({ stringValue: "failed" });
      expect(messages.get("msg-3")?.alert_level).toEqual({ stringValue: "red" });

      forceSheetsFailure = false;
      const rRecover = await postProcess("msg-3");
      expect(rRecover.status).toBe(200);
      expect(ledger.get("ops_msg_msg-3")?.status).toEqual({ stringValue: "written" });
      expect(messages.get("msg-3")?.ai_status).toEqual({ stringValue: "logged" });
      expect(messages.get("msg-3")?.ai_category).toEqual({ stringValue: "Expense" }); // direction guard overrode Sales!
      expect(sheetAppendCount).toBe(2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
