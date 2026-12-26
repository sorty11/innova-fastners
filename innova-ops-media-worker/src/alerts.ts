import type { AiExtractionResult } from "./ai";

export type AlertLevel = "none" | "info" | "warning" | "red";

export type AlertThresholds = {
  largeTransactionAmount: number;
  largeSalaryAmount: number;
  maxAllowedRate: number;
};

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholds = {
  largeTransactionAmount: 50000,
  largeSalaryAmount: 100000,
  maxAllowedRate: 100000,
};

export function resolveAlertThresholds(env?: {
  ALERT_LARGE_TX_THRESHOLD?: string;
  ALERT_SALARY_THRESHOLD?: string;
  ALERT_MAX_RATE?: string;
}): AlertThresholds {
  const parsePos = (raw: string | undefined, fallback: number): number => {
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    largeTransactionAmount: parsePos(env?.ALERT_LARGE_TX_THRESHOLD, DEFAULT_ALERT_THRESHOLDS.largeTransactionAmount),
    largeSalaryAmount: parsePos(env?.ALERT_SALARY_THRESHOLD, DEFAULT_ALERT_THRESHOLDS.largeSalaryAmount),
    maxAllowedRate: parsePos(env?.ALERT_MAX_RATE, DEFAULT_ALERT_THRESHOLDS.maxAllowedRate),
  };
}

export type OwnerAlertResult = {
  alertLevel: AlertLevel;
  alertType: string | null;
  alertReason: string | null;
};

function extractPrimaryAmount(extraction: AiExtractionResult): number | null {
  const ext = extraction.extracted ?? {};
  const candidates = [ext.total_amount, ext.amount_received, ext.fund_amount];
  for (const c of candidates) {
    if (c !== null && c !== undefined && c !== "") {
      const n = Number(c);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

export function evaluateOwnerAlert(params: {
  extraction: AiExtractionResult;
  sheetsSyncFailed?: boolean;
  persistenceFailed?: boolean;
  duplicateConflict?: boolean;
  entityUncertain?: boolean;
  thresholds?: AlertThresholds;
}): OwnerAlertResult {
  const t = params.thresholds ?? DEFAULT_ALERT_THRESHOLDS;

  if (params.persistenceFailed) {
    return {
      alertLevel: "red",
      alertType: "persistence_failed",
      alertReason: "Failed to persist transaction in Firestore ledger; retry required.",
    };
  }
  if (params.sheetsSyncFailed) {
    return {
      alertLevel: "red",
      alertType: "sheets_write_failed",
      alertReason: "Saved to Firestore ledger, but Google Sheets sync failed. Retry sync to complete.",
    };
  }
  if (params.duplicateConflict) {
    return {
      alertLevel: "red",
      alertType: "duplicate_conflict",
      alertReason: "Duplicate or conflicting transaction detected; owner check recommended.",
    };
  }

  if (params.extraction.is_correction_or_negation) {
    return {
      alertLevel: "red",
      alertType: "correction_or_negation",
      alertReason: "Correction or cancellation detected; verify against existing records.",
    };
  }

  const amount = extractPrimaryAmount(params.extraction);
  if (amount !== null && amount < 0) {
    return {
      alertLevel: "red",
      alertType: "suspicious_value",
      alertReason: `Negative financial amount detected (₹${amount}).`,
    };
  }

  if (amount !== null) {
    if (params.extraction.category === "SALARY" && amount >= t.largeSalaryAmount) {
      return {
        alertLevel: "red",
        alertType: "large_transaction",
        alertReason: `Unusually large salary entry (₹${amount} ≥ threshold ₹${t.largeSalaryAmount}).`,
      };
    }
    if (params.extraction.category !== "SALARY" && amount >= t.largeTransactionAmount) {
      return {
        alertLevel: "red",
        alertType: "large_transaction",
        alertReason: `Unusually large transaction (₹${amount} ≥ threshold ₹${t.largeTransactionAmount}).`,
      };
    }
  }

  const items = Array.isArray(params.extraction.extracted?.items)
    ? (params.extraction.extracted.items as Array<Record<string, unknown>>)
    : [];
  for (const item of items) {
    const rate = Number(item.rate);
    if (Number.isFinite(rate) && (rate < 0 || rate > t.maxAllowedRate)) {
      return {
        alertLevel: "red",
        alertType: "suspicious_value",
        alertReason: `Unusual unit rate detected (₹${rate}).`,
      };
    }
  }

  if (params.entityUncertain) {
    return {
      alertLevel: "warning",
      alertType: "entity_uncertain",
      alertReason: "Ambiguous entity saved as pending; staff clarification requested.",
    };
  }

  if (params.extraction.category === "general_chat") {
    return { alertLevel: "none", alertType: null, alertReason: null };
  }

  return {
    alertLevel: "info",
    alertType: "recorded",
    alertReason: null,
  };
}
