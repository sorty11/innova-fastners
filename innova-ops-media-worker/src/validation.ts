import type { AiExtractionResult } from "./ai";
import { validateToolingExtraction } from "./tooling";

export type ValidationOutcome =
  | { valid: true }
  | { valid: false; status: "ignored" | "needs_review"; reason: string };

const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_ATTENDANCE = new Set(["P", "A", "H", "H/F"]);

export function validateExtractionForSheet(
  extraction: AiExtractionResult,
  options?: { uncertainSpans?: string[] },
): ValidationOutcome {
  if (extraction.category === "general_chat") {
    return { valid: false, status: "ignored", reason: "General conversation" };
  }

  if (extraction.category === "TOOLING") {
    if (extraction.is_correction_or_negation) {
      return {
        valid: false,
        status: "needs_review",
        reason: "Message contains a correction or negation; owner review required.",
      };
    }
    const uncertainSpans = options?.uncertainSpans ?? [];
    if (uncertainSpans.length > 0) {
      return {
        valid: false,
        status: "needs_review",
        reason: `Unclear audio transcript segments: ${uncertainSpans.join(", ")}`,
      };
    }
    // Run Tooling-specific validation BEFORE generic confidence checks so users get
    // actionable clarification questions instead of "Low extraction confidence".
    const toolingRes = validateToolingExtraction(extraction);
    if (!toolingRes.valid) {
      return { valid: false, status: "needs_review", reason: toolingRes.reason };
    }
    if (typeof extraction.confidence !== "number" || extraction.confidence < 0.75) {
      return {
        valid: false,
        status: "needs_review",
        reason: "Low extraction confidence; please verify.",
      };
    }
    const missing = extraction.missing_or_uncertain_fields ?? [];
    if (missing.length > 0) {
      return {
        valid: false,
        status: "needs_review",
        reason: `Missing or uncertain fields: ${missing.join(", ")}`,
      };
    }
    return { valid: true };
  }

  if (extraction.is_correction_or_negation) {
    return {
      valid: false,
      status: "needs_review",
      reason: "Message contains a correction or negation; owner review required.",
    };
  }

  if (extraction.has_multiple_transactions) {
    return {
      valid: false,
      status: "needs_review",
      reason: "Message contains multiple transactions; owner review required.",
    };
  }

  const uncertainSpans = options?.uncertainSpans ?? [];
  if (uncertainSpans.length > 0) {
    return {
      valid: false,
      status: "needs_review",
      reason: `Unclear audio transcript segments: ${uncertainSpans.join(", ")}`,
    };
  }

  const rawMissing = extraction.missing_or_uncertain_fields ?? [];
  const ext = extraction.extracted ?? {};
  const isOutgoingExpenseOnly =
    extraction.category === "Expense" &&
    Number(ext.total_amount) > 0 &&
    (ext.fund_amount === null || ext.fund_amount === undefined || Number(ext.fund_amount) === 0);

  const missing = isOutgoingExpenseOnly
    ? rawMissing.filter((f) => f !== "payment_mode" && f !== "fund_source")
    : extraction.category === "PAYMENT_RECEIVED"
      ? rawMissing.filter((f) => f !== "sale_reference" && f !== "remaining_balance")
      : rawMissing;

  if (missing.length > 0) {
    return {
      valid: false,
      status: "needs_review",
      reason: `Missing or uncertain fields: ${missing.join(", ")}`,
    };
  }

  if (typeof extraction.confidence !== "number" || extraction.confidence < 0.75) {
    return {
      valid: false,
      status: "needs_review",
      reason: "Low extraction confidence; please verify.",
    };
  }

  const dateStr = typeof ext.date === "string" ? ext.date.trim() : "";
  if (!VALID_DATE_RE.test(dateStr)) {
    return {
      valid: false,
      status: "needs_review",
      reason: "Missing or invalid transaction date (expected YYYY-MM-DD).",
    };
  }

  if (extraction.category === "Expense") {
    const rawExpense = ext.total_amount;
    const rawFund = ext.fund_amount;
    const expenseAmt = rawExpense === null || rawExpense === undefined || rawExpense === "" ? 0 : Number(rawExpense);
    const fundAmt = rawFund === null || rawFund === undefined || rawFund === "" ? 0 : Number(rawFund);

    if (!Number.isFinite(expenseAmt) || expenseAmt < 0 || !Number.isFinite(fundAmt) || fundAmt < 0) {
      return { valid: false, status: "needs_review", reason: "Invalid negative or non-numeric amount." };
    }
    if (expenseAmt <= 0 && fundAmt <= 0) {
      return { valid: false, status: "needs_review", reason: "Missing expense or incoming fund amount." };
    }

    const desc = typeof ext.description === "string" ? ext.description.trim() : "";
    const fundSource = typeof ext.fund_source === "string" ? ext.fund_source.trim() : "";

    if (expenseAmt > 0 && !desc) {
      return { valid: false, status: "needs_review", reason: "Missing expense description." };
    }
    if (fundAmt > 0 && !fundSource) {
      return { valid: false, status: "needs_review", reason: "Missing fund source for incoming funds." };
    }
    return { valid: true };
  }

  if (extraction.category === "PAYMENT_RECEIVED") {
    const amountReceived = Number(ext.amount_received ?? ext.total_amount);
    const party = typeof ext.party_name === "string" ? ext.party_name.trim() : "";
    if (!Number.isFinite(amountReceived) || amountReceived <= 0) {
      return {
        valid: false,
        status: "needs_review",
        reason: "Missing or invalid payment amount received.",
      };
    }
    if (!party) {
      return {
        valid: false,
        status: "needs_review",
        reason: "Missing customer name for customer payment; cannot allocate.",
      };
    }
    return { valid: true };
  }

  if (extraction.category === "Sales" || extraction.category === "Purchase") {
    const party = typeof ext.party_name === "string" ? ext.party_name.trim() : "";
    const items = Array.isArray(ext.items) ? ext.items : [];
    if (!party) {
      return {
        valid: false,
        status: "needs_review",
        reason: `Missing ${extraction.category === "Sales" ? "customer" : "supplier"} name.`,
      };
    }
    if (items.length === 0) {
      return { valid: false, status: "needs_review", reason: "Missing product line items." };
    }
    for (const item of items) {
      const it = item as Record<string, unknown>;
      const rate = Number(it.rate);
      if (!it.name || !Number.isFinite(rate) || rate <= 0) {
        return {
          valid: false,
          status: "needs_review",
          reason: "Incomplete item name or rate.",
        };
      }

      if (extraction.category === "Sales") {
        const basis = typeof it.pricing_basis === "string" ? it.pricing_basis.trim().toUpperCase() : "";
        if (basis !== "PER_KG" && basis !== "PER_BOX") {
          return {
            valid: false,
            status: "needs_review",
            reason: "Ambiguous or missing pricing_basis (expected PER_KG or PER_BOX).",
          };
        }
        const weightKg = Number(it.weight_kg ?? (String(it.unit ?? "").toUpperCase().includes("KG") ? it.qty : 0));
        const boxCount = Number(it.box_count ?? (String(it.unit ?? "").toUpperCase().includes("BOX") ? it.qty : 0));
        if (basis === "PER_KG" && (!Number.isFinite(weightKg) || weightKg <= 0)) {
          return {
            valid: false,
            status: "needs_review",
            reason: "Missing or invalid weight_kg for PER_KG pricing.",
          };
        }
        if (basis === "PER_BOX" && (!Number.isFinite(boxCount) || boxCount <= 0)) {
          return {
            valid: false,
            status: "needs_review",
            reason: "Missing or invalid box_count for PER_BOX pricing.",
          };
        }
      } else {
        const qty = Number(it.qty);
        if (!Number.isFinite(qty) || qty <= 0) {
          return {
            valid: false,
            status: "needs_review",
            reason: "Incomplete item quantity.",
          };
        }
      }
    }
    return { valid: true };
  }

  if (extraction.category === "SALARY") {
    const party = typeof ext.party_name === "string" ? ext.party_name.trim() : "";
    const amount = Number(ext.total_amount);
    if (!party) {
      return { valid: false, status: "needs_review", reason: "Missing employee name for SALARY." };
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return { valid: false, status: "needs_review", reason: "Missing or invalid salary payment amount." };
    }
    return { valid: true };
  }

  if (extraction.category === "Present Sheet") {
    const att = Array.isArray(ext.attendance) ? ext.attendance : [];
    if (att.length === 0) {
      return { valid: false, status: "needs_review", reason: "Missing attendance entries." };
    }
    for (const entry of att) {
      const e = entry as Record<string, unknown>;
      const status = typeof e.status === "string" ? e.status.trim().toUpperCase() : "";
      if (!e.staff_name || !VALID_ATTENDANCE.has(status)) {
        return {
          valid: false,
          status: "needs_review",
          reason: "Invalid worker name or attendance code (expected P, A, H, or H/F).",
        };
      }
    }
    return { valid: true };
  }

  return { valid: false, status: "needs_review", reason: "Unsupported category." };
}
