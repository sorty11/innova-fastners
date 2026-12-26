import type { AiCategory, AiExtractionResult } from "./ai";
import { validateExtractionForSheet } from "./validation";

export type TransactionDirection =
  | "OUTGOING"
  | "INCOMING"
  | "OUTGOING_GOODS"
  | "AMBIGUOUS"
  | null;

const CONSUMER_MARKETPLACE_RE = /\b(Blinkit|Zepto|Swiggy Instamart|Zomato|BigBasket)\b/i;
const INCOMING_MONEY_RE =
  /\b(received|mila|mile|mili|aaya|aaye|aayi|refund|cashback|settlement|payout|मिळाले|आले|मिला|मिले)\b/i;
const OUTGOING_MONEY_RE =
  /\b(gaye|gaya|gayi|diye|diya|kharch|spent|paid|pay|kharida|kharide|order|ordered|pe\b|गेले|दिले|खर्च|खरीदा)\b/i;
const INVENTORY_PROCUREMENT_RE =
  /\b(raw\s*material|inventory|stock|production|factory\s+ke\s+liye|wire\s*coil|coil|steel|rod|material|factory\s+material)\b/i;
const CUSTOMER_SALE_GOODS_RE =
  /\b(customer\s+ko\b.*\b(maal|goods|screw|box|kg)\b.*\b(diya|bheja|sold|becha)|sold\s+to|becha|maal\s+diya)\b/i;
const CUSTOMER_PAYMENT_RE =
  /\b(customer\s+se\b.*\b(mile|mila|mili|received|aaye|aaya)|se\s+\d+.*\b(mile|mila|mili|aaye|aaya|received))\b/i;
const SUPPLIER_PAYMENT_RE =
  /\b(supplier\s+ko\b.*\b(diye|diya|paid|bheje)|vendor\s+ko\b.*\b(diye|diya|paid|bheje))\b/i;

function extractAmount(ext: Record<string, unknown>, text: string): number | null {
  for (const k of ["total_amount", "amount_received", "fund_amount"]) {
    const v = ext[k];
    if (v !== null && v !== undefined && v !== "") {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  const m = text.match(/(\d+(?:\.\d+)?)\s*(?:₹|rs\.?|inr|rupaye|rupees?|रुपये|रुपए)?/i);
  if (m?.[1]) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export type ClassifiedExtraction = AiExtractionResult & {
  direction?: TransactionDirection;
};

/**
 * Deterministic safety guard for transaction direction and category classification.
 * - Never classifies "Blinkit order 315 rupaye" as Sales merely because of "order".
 * - Marketplace purchases (Blinkit, Zepto, Swiggy Instamart, etc.) default to Expense (OUTGOING)
 *   unless explicitly stated as inventory/raw-material procurement or incoming refund/payout.
 * - Distinguishes vendor/supplier payments (OUTGOING Expense/Purchase) from customer receipts (INCOMING PAYMENT_RECEIVED).
 * - Preserves exact amounts and never invents missing values.
 */
export function applyDirectionAndCategoryRules(
  normalizedText: string,
  extraction: AiExtractionResult,
): {
  extraction: ClassifiedExtraction;
  needsDirectionClarification: boolean;
  clarificationQuestion: string | null;
} {
  const text = (normalizedText || extraction.transcript || "").trim();
  const ext: Record<string, unknown> = { ...(extraction.extracted ?? {}) };
  let category: AiCategory = extraction.category;
  let direction: TransactionDirection = null;
  let summary = extraction.summary;
  let needsDirectionClarification = false;
  let clarificationQuestion: string | null = null;

  if (category === "TOOLING" || category === "Present Sheet" || category === "SALARY" || category === "general_chat") {
    return {
      extraction: { ...extraction, extracted: ext, direction: category === "SALARY" ? "OUTGOING" : null },
      needsDirectionClarification: false,
      clarificationQuestion: null,
    };
  }

  const marketplaceMatch = text.match(CONSUMER_MARKETPLACE_RE);
  const hasIncoming = INCOMING_MONEY_RE.test(text);
  const hasOutgoing = OUTGOING_MONEY_RE.test(text);
  const hasInventory = INVENTORY_PROCUREMENT_RE.test(text);
  const hasCustomerGoods = CUSTOMER_SALE_GOODS_RE.test(text);
  const hasCustomerPayment = CUSTOMER_PAYMENT_RE.test(text);
  const hasSupplierPayment = SUPPLIER_PAYMENT_RE.test(text);

  // Rule 1 & 5: Consumer marketplace purchases (Blinkit, Zepto, Swiggy Instamart, etc.)
  if (marketplaceMatch && !hasIncoming) {
    const merchant = marketplaceMatch[1];
    const amt = extractAmount(ext, text);
    if (hasOutgoing && !hasInventory) {
      category = "Expense";
      direction = "OUTGOING";
      ext.merchant = merchant;
      ext.party_name = merchant;
      ext.direction = "OUTGOING";
      if (amt !== null) {
        ext.total_amount = amt;
        ext.amount_received = null;
      }
      if (!ext.description || String(ext.description).trim() === "") {
        ext.description = /\border\b/i.test(text) ? `${merchant} order` : `${merchant} expense`;
      }
      summary = `${merchant} ${/\border\b/i.test(text) ? "order" : "expense"}${amt !== null ? ` — ₹${amt}` : ""}`;
    } else if (hasOutgoing && hasInventory) {
      category = "Purchase";
      direction = "OUTGOING";
      ext.merchant = merchant;
      ext.party_name = merchant;
      ext.direction = "OUTGOING";
      if (amt !== null) {
        ext.total_amount = amt;
        ext.amount_received = null;
      }
    } else if (!hasOutgoing) {
      // Truly ambiguous (e.g., "Blinkit 315" with no order/paid/received verb)
      direction = "AMBIGUOUS";
      ext.direction = "AMBIGUOUS";
      needsDirectionClarification = true;
      clarificationQuestion = `Was ₹${amt ?? "?"} with ${merchant} an outgoing expense or money received?`;
    }
  } else if (hasSupplierPayment && !hasIncoming) {
    // Rule 7: Vendor / supplier payment is OUTGOING (Expense), never customer receipt
    category = "Expense";
    direction = "OUTGOING";
    ext.direction = "OUTGOING";
    const amt = extractAmount(ext, text);
    if (amt !== null) {
      ext.total_amount = amt;
      ext.amount_received = null;
    }
    if (!ext.description || String(ext.description).trim() === "") {
      ext.description = "Supplier payment";
    }
  } else if (hasInventory && hasOutgoing && !hasCustomerGoods && !hasIncoming) {
    // Rule 4: Goods/material purchased for factory inventory or production = Purchase
    category = "Purchase";
    direction = "OUTGOING";
    ext.direction = "OUTGOING";
    const amt = extractAmount(ext, text);
    if (amt !== null) {
      ext.total_amount = amt;
      ext.amount_received = null;
    }
  } else if (hasCustomerPayment && !hasSupplierPayment) {
    // Rule 2: Money received from a customer = PAYMENT_RECEIVED (INCOMING)
    category = "PAYMENT_RECEIVED";
    direction = "INCOMING";
    ext.direction = "INCOMING";
    const amt = extractAmount(ext, text);
    if (amt !== null) {
      ext.amount_received = amt;
      ext.total_amount = amt;
    }
  } else if (hasCustomerGoods) {
    // Rule 3: Goods sold to a customer = Sales (OUTGOING_GOODS)
    category = "Sales";
    direction = "OUTGOING_GOODS";
    ext.direction = "OUTGOING_GOODS";
  } else if (category === "PAYMENT_RECEIVED") {
    direction = "INCOMING";
    ext.direction = "INCOMING";
  } else if (category === "Expense" || category === "Purchase") {
    direction = "OUTGOING";
    ext.direction = "OUTGOING";
  } else if (category === "Sales") {
    // Rule 6: Never infer Sales from the word "order" alone without customer/sale cues
    if (/\border\b/i.test(text) && !/\b(customer|client|party|buyer|sold|becha|dispatch|maal\s+diya)\b/i.test(text)) {
      direction = "AMBIGUOUS";
      ext.direction = "AMBIGUOUS";
      needsDirectionClarification = true;
      const amt = extractAmount(ext, text);
      clarificationQuestion = `Is this order${amt !== null ? ` (₹${amt})` : ""} a purchase/expense paid by the company or a sale to a customer?`;
    } else {
      direction = "OUTGOING_GOODS";
      ext.direction = "OUTGOING_GOODS";
    }
  }

  return {
    extraction: {
      ...extraction,
      category,
      summary,
      extracted: ext,
      direction,
    },
    needsDirectionClarification,
    clarificationQuestion,
  };
}

/**
 * Merges a staff clarification reply into a pending transaction while preserving the original
 * category, direction, and already-valid fields.
 */
export function mergePendingGeneralClarification(params: {
  pending: AiExtractionResult;
  reply: AiExtractionResult;
  replyText?: string | null;
}): AiExtractionResult {
  const pExt: Record<string, unknown> = { ...(params.pending.extracted ?? {}) };
  const rExt: Record<string, unknown> = { ...(params.reply.extracted ?? {}) };
  const mergedExt: Record<string, unknown> = { ...pExt };

  for (const [key, val] of Object.entries(rExt)) {
    const existing = mergedExt[key];
    const isEmpty =
      existing === null ||
      existing === undefined ||
      existing === "" ||
      (Array.isArray(existing) && existing.length === 0);
    const hasReplyVal =
      val !== null &&
      val !== undefined &&
      val !== "" &&
      !(Array.isArray(val) && val.length === 0);
    if (isEmpty && hasReplyVal) {
      mergedExt[key] = val;
    }
  }

  // Handle concise entity clarifications (e.g. pending "blanket order 315 rupaye" + reply "Blinkit")
  const rawReply = (params.replyText ?? params.reply.transcript ?? "").trim();
  const pendingMissing = params.pending.missing_or_uncertain_fields ?? [];
  const wasBlinkitAmbiguous = pendingMissing.includes("blanket_vs_blinkit");
  if (wasBlinkitAmbiguous && /\bblink\s*it\b/i.test(rawReply)) {
    mergedExt.merchant = "Blinkit";
    mergedExt.party_name = "Blinkit";
    mergedExt.direction = "OUTGOING";
    if (!mergedExt.description || /blanket/i.test(String(mergedExt.description))) {
      mergedExt.description = "Blinkit order";
    }
  } else if (wasBlinkitAmbiguous && /\bblanket\b/i.test(rawReply)) {
    mergedExt.direction = "OUTGOING";
    if (!mergedExt.description || String(mergedExt.description).trim() === "") {
      mergedExt.description = "Blanket order";
    }
  }

  const remainingMissing = pendingMissing.filter((field) => {
    if (field === "blanket_vs_blinkit") {
      return !/\b(blink\s*it|blanket)\b/i.test(rawReply);
    }
    const v = mergedExt[field];
    return v === null || v === undefined || v === "";
  });

  const baseCategory: AiCategory =
    wasBlinkitAmbiguous && /\b(blink\s*it|blanket)\b/i.test(rawReply)
      ? "Expense"
      : params.pending.category;

  const baseMerged: AiExtractionResult = {
    ...params.pending,
    category: baseCategory,
    transcript: params.pending.transcript ?? params.reply.transcript ?? null,
    summary:
      wasBlinkitAmbiguous && /\bblink\s*it\b/i.test(rawReply)
        ? `Blinkit order${mergedExt.total_amount ? ` — ₹${mergedExt.total_amount}` : ""}`
        : params.pending.summary,
    confidence: Math.max(params.pending.confidence ?? 0, params.reply.confidence ?? 0, 0.85),
    missing_or_uncertain_fields: remainingMissing,
    extracted: mergedExt,
  };

  return baseMerged;
}

export const GENERAL_CLARIFICATION_WINDOW_MS = 15 * 60 * 1000;

export type ResolvePendingGeneralResult =
  | { status: "none" }
  | { status: "ambiguous"; reason: string }
  | {
      status: "still_incomplete";
      reason: string;
      originalMessageId: string;
      mergedExtraction: AiExtractionResult;
    }
  | {
      status: "resolved";
      originalMessageId: string;
      mergedExtraction: AiExtractionResult;
    };

function decodeFirestoreValue(val: unknown): unknown {
  if (!val || typeof val !== "object") return undefined;
  const v = val as Record<string, unknown>;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) {
    const arr = (v.arrayValue as { values?: unknown[] })?.values ?? [];
    return arr.map(decodeFirestoreValue);
  }
  if ("mapValue" in v) {
    const fields = (v.mapValue as { fields?: Record<string, unknown> })?.fields ?? {};
    const out: Record<string, unknown> = {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(fv);
    }
    return out;
  }
  return undefined;
}

/**
 * Resolves a staff/owner clarification reply against an existing non-Tooling pending_info
 * transaction. Strictly isolated by sender_id and conversation_staff_id, with a 15-minute window.
 */
export async function findAndResolvePendingGeneralContext(params: {
  projectId: string;
  accessToken: string;
  currentMessageId: string;
  replyExtraction: AiExtractionResult;
  replyText?: string | null;
  nowMs?: number;
  fetchFn?: typeof fetch;
}): Promise<ResolvePendingGeneralResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const nowMs = params.nowMs ?? Date.now();
  const baseDoc = `projects/${params.projectId}/databases/(default)/documents`;

  const curRes = await fetchImpl(
    `https://firestore.googleapis.com/v1/${baseDoc}/ops_messages/${encodeURIComponent(params.currentMessageId)}`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } },
  );
  if (!curRes.ok) return { status: "none" };
  const curDoc = (await curRes.json()) as {
    fields?: {
      sender_id?: { stringValue?: string };
      conversation_staff_id?: { stringValue?: string; nullValue?: unknown };
    };
  };
  const currentSenderId = curDoc.fields?.sender_id?.stringValue ?? "";
  const currentConvId = curDoc.fields?.conversation_staff_id?.stringValue ?? null;
  if (!currentSenderId) return { status: "none" };

  const runQueryRes = await fetchImpl(`https://firestore.googleapis.com/v1/${baseDoc}:runQuery`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "ops_messages" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: "ai_status" },
                  op: "EQUAL",
                  value: { stringValue: "needs_review" },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: "sender_id" },
                  op: "EQUAL",
                  value: { stringValue: currentSenderId },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: "conversation_staff_id" },
                  op: "EQUAL",
                  value: currentConvId === null ? { nullValue: null } : { stringValue: currentConvId },
                },
              },
            ],
          },
        },
        orderBy: [{ field: { fieldPath: "created_at" }, direction: "DESCENDING" }],
        limit: 20,
      },
    }),
  });
  if (!runQueryRes.ok) return { status: "none" };

  const queryRows = (await runQueryRes.json()) as Array<{
    document?: {
      name?: string;
      fields?: {
        sender_id?: { stringValue?: string };
        conversation_staff_id?: { stringValue?: string; nullValue?: unknown };
        created_at?: { timestampValue?: string };
        ai_category?: { stringValue?: string };
        ai_extracted?: unknown;
      };
    };
  }>;

  const candidates: Array<{ id: string; extraction: AiExtractionResult }> = [];
  for (const row of queryRows) {
    const d = row.document;
    if (!d?.name || !d.fields) continue;
    const docId = d.name.split("/").pop() ?? "";
    if (!docId || docId === params.currentMessageId) continue;

    // Non-Tooling resolver skips TOOLING (handled by tooling.ts)
    const cat = d.fields.ai_category?.stringValue ?? "";
    if (cat === "TOOLING") continue;

    const senderId = d.fields.sender_id?.stringValue ?? "";
    const convId = d.fields.conversation_staff_id?.stringValue ?? null;
    // Strict sender & conversation isolation (null === null for owner General AI Entry)
    if (senderId !== currentSenderId || convId !== currentConvId) continue;

    const createdMs = d.fields.created_at?.timestampValue
      ? Date.parse(d.fields.created_at.timestampValue)
      : NaN;
    if (!Number.isFinite(createdMs) || nowMs - createdMs > GENERAL_CLARIFICATION_WINDOW_MS) {
      continue;
    }

    const decoded = decodeFirestoreValue(d.fields.ai_extracted) as AiExtractionResult | undefined;
    if (decoded && typeof decoded === "object" && decoded.category && decoded.category !== "TOOLING" && decoded.category !== "general_chat") {
      candidates.push({ id: docId, extraction: decoded });
    }
  }

  if (candidates.length === 0) return { status: "none" };
  if (candidates.length > 1) {
    return {
      status: "ambiguous",
      reason: "Multiple pending transactions found. Please specify which entry you are clarifying.",
    };
  }

  const pending = candidates[0];
  const merged = mergePendingGeneralClarification({
    pending: pending.extraction,
    reply: params.replyExtraction,
    replyText: params.replyText,
  });

  const check = validateExtractionForSheet(merged);
  if (!check.valid) {
    return {
      status: "still_incomplete",
      reason: check.reason,
      originalMessageId: pending.id,
      mergedExtraction: merged,
    };
  }

  return {
    status: "resolved",
    originalMessageId: pending.id,
    mergedExtraction: merged,
  };
}
