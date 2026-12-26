import type { AiExtractionResult } from "./ai";

export const TOOLING_MACHINES = [
  "HEADER 1",
  "HEADER 2",
  "HEADER 3",
  "HEADER 4",
  "HEADER 5",
  "HEADER 6",
  "HEADER 7",
  "HEADER 1 SDS",
  "ROLLING 1",
  "ROLLING 2",
  "ROLLING 3",
  "ROLLING 4",
  "ROLLING 5",
  "ROLLING 6",
  "ROLLING 1 SDS",
  "POINTING MACHINE",
] as const;

export const TOOLING_TOOL_CATEGORIES = [
  "2ND PUNCH",
  "SECOND PUNCH CASING",
  "FIRST PUNCH",
  "FIRST PUNCH PIN",
  "FIRST PUNCH CASING",
  "DIE",
  "DIE PIN",
  "CUTTER",
  "WIRE DIE",
  "FINGER",
  "ROLLING DIE",
  "SDS POINT DIE",
] as const;

export const TOOLING_ACTIONS = [
  "REPLACED",
  "CHANGED",
  "REPAIRED",
  "ADJUSTED",
  "REMOVED",
  "INSTALLED",
] as const;

export type ToolingAction = (typeof TOOLING_ACTIONS)[number];
export type ToolingMachine = (typeof TOOLING_MACHINES)[number];
export type ToolingToolCategory = (typeof TOOLING_TOOL_CATEGORIES)[number];

export type ToolingEventInput = {
  machine?: string | null;
  tool?: string | null;
  action?: string | null;
  date?: string | null;
  tool_serial?: string | null;
  tool_description?: string | null;
  notes?: string | null;
};

export type NormalizedToolingEvent = {
  machine: ToolingMachine;
  tool: ToolingToolCategory;
  action: ToolingAction;
  date: string;
  toolSerial: string;
  toolDescription: string;
  notes: string;
};

export function normalizeToolingAction(raw: string | null | undefined): ToolingAction | null {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return "REPLACED";
  }
  const k = cleanKey(String(raw));
  if (k === "REPLACED" || k === "REPLACE" || k === "CHANGE" || k === "CHANGED" || k === "BADLA" || k === "BADLI" || k === "BADAL DIYA" || k === "बदलला" || k === "बदलली" || k === "बदलले") {
    return k === "CHANGED" || k === "CHANGE" ? "CHANGED" : "REPLACED";
  }
  if (k === "REPAIRED" || k === "REPAIR" || k === "रिपेअर") return "REPAIRED";
  if (k === "ADJUSTED" || k === "ADJUST" || k === "SETTING" || k === "सेटिंग") return "ADJUSTED";
  if (k === "REMOVED" || k === "REMOVE" || k === "NIKALA" || k === "काढला") return "REMOVED";
  if (k === "INSTALLED" || k === "INSTALL" || k === "LAGAYA" || k === "लावला") return "INSTALLED";
  return null;
}

const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidCalendarDate(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== "string") return false;
  const s = raw.trim();
  if (!VALID_DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function cleanKey(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

export function normalizeToolingMachine(raw: string | null | undefined): ToolingMachine | null {
  if (!raw || typeof raw !== "string") return null;
  const k = cleanKey(raw);
  if (!k) return null;

  const exact = TOOLING_MACHINES.find((m) => m === k);
  if (exact) return exact;

  // Safe unambiguous aliases (Hindi/Hinglish/spacing variations)
  const aliases: Record<string, ToolingMachine> = {
    "HEADER 1": "HEADER 1",
    "HEADER ONE": "HEADER 1",
    "H1": "HEADER 1",
    "H 1": "HEADER 1",
    "H2": "HEADER 2",
    "HEADER TWO": "HEADER 2",
    "H 2": "HEADER 2",
    "H3": "HEADER 3",
    "HEADER THREE": "HEADER 3",
    "H 3": "HEADER 3",
    "H4": "HEADER 4",
    "H 4": "HEADER 4",
    "H5": "HEADER 5",
    "H 5": "HEADER 5",
    "H6": "HEADER 6",
    "H 6": "HEADER 6",
    "H7": "HEADER 7",
    "H 7": "HEADER 7",
    "HEADER 1SDS": "HEADER 1 SDS",
    "HEADER SDS 1": "HEADER 1 SDS",
    "SDS HEADER 1": "HEADER 1 SDS",
    "R1": "ROLLING 1",
    "R 1": "ROLLING 1",
    "R2": "ROLLING 2",
    "R 2": "ROLLING 2",
    "R3": "ROLLING 3",
    "R 3": "ROLLING 3",
    "ROLLING THREE": "ROLLING 3",
    "ROLLING TEEN": "ROLLING 3",
    "ROLLING MACHINE NUMBER TEEN": "ROLLING 3",
    "R4": "ROLLING 4",
    "R 4": "ROLLING 4",
    "R5": "ROLLING 5",
    "R 5": "ROLLING 5",
    "R6": "ROLLING 6",
    "R 6": "ROLLING 6",
    "ROLLING 1SDS": "ROLLING 1 SDS",
    "ROLLING SDS 1": "ROLLING 1 SDS",
    "SDS ROLLING 1": "ROLLING 1 SDS",
    "POINTING": "POINTING MACHINE",
  };
  return aliases[k] ?? null;
}

export function normalizeToolingTool(raw: string | null | undefined): ToolingToolCategory | null {
  if (!raw || typeof raw !== "string") return null;
  const k = cleanKey(raw);
  if (!k) return null;

  const exact = TOOLING_TOOL_CATEGORIES.find((t) => t === k);
  if (exact) return exact;

  // Safe unambiguous aliases only — never guess generic "PUNCH" or "CASING"
  const aliases: Record<string, ToolingToolCategory> = {
    "SECOND PUNCH": "2ND PUNCH",
    "2 PUNCH": "2ND PUNCH",
    "2ND PUNCH CASING": "SECOND PUNCH CASING",
    "1ST PUNCH": "FIRST PUNCH",
    "1 PUNCH": "FIRST PUNCH",
    "1ST PUNCH PIN": "FIRST PUNCH PIN",
    "1ST PUNCH CASING": "FIRST PUNCH CASING",
  };
  return aliases[k] ?? null;
}

export function colIndexToLetter(col0Based: number): string {
  let n = col0Based + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function extractRawToolingEvents(extraction: AiExtractionResult): ToolingEventInput[] {
  const ext = extraction.extracted ?? {};
  if (Array.isArray(ext.tooling_events)) {
    return ext.tooling_events as ToolingEventInput[];
  }
  return [];
}

export type ToolingValidationResult =
  | { valid: true; events: NormalizedToolingEvent[] }
  | { valid: false; status: "needs_review"; reason: string };

export function validateToolingExtraction(extraction: AiExtractionResult): ToolingValidationResult {
  const ext = extraction.extracted ?? {};
  const fallbackDate = typeof ext.date === "string" ? ext.date.trim() : "";
  const rawEvents = extractRawToolingEvents(extraction);

  if (rawEvents.length === 0) {
    return {
      valid: false,
      status: "needs_review",
      reason: "Missing structured tooling_events; information required.",
    };
  }

  const normalized: NormalizedToolingEvent[] = [];

  for (let i = 0; i < rawEvents.length; i++) {
    const ev = rawEvents[i];
    const machineRaw = String(ev.machine ?? "").trim();
    const machine = normalizeToolingMachine(machineRaw);
    const toolRaw = String(ev.tool ?? "").trim();
    const tool = normalizeToolingTool(toolRaw);
    const isPunchAmbiguous = !tool && /punch/i.test(toolRaw);
    const action = normalizeToolingAction(ev.action);

    if (!machine && isPunchAmbiguous) {
      return {
        valid: false,
        status: "needs_review",
        reason: "Which machine was this tool changed on? And which punch category — First Punch or Second Punch?",
      };
    }
    if (!machine) {
      return {
        valid: false,
        status: "needs_review",
        reason: "Which machine was this tool changed on?",
      };
    }
    if (!tool) {
      return {
        valid: false,
        status: "needs_review",
        reason: isPunchAmbiguous || !toolRaw
          ? "Which punch category — First Punch or Second Punch?"
          : `Which tool category was changed? ("${toolRaw}" not recognized)`,
      };
    }
    if (!action) {
      return {
        valid: false,
        status: "needs_review",
        reason: "What happened to the tool — replaced, repaired, adjusted, installed, or removed?",
      };
    }

    const dateStr = String(ev.date ?? fallbackDate).trim();
    if (!dateStr) {
      return {
        valid: false,
        status: "needs_review",
        reason: "Which date was this tool changed? Please share the date (YYYY-MM-DD).",
      };
    }
    if (!isValidCalendarDate(dateStr)) {
      return {
        valid: false,
        status: "needs_review",
        reason: `Tooling event #${i + 1} has invalid replacement date "${dateStr}" (expected a valid YYYY-MM-DD date).`,
      };
    }

    normalized.push({
      machine,
      tool,
      action,
      date: dateStr,
      toolSerial: ev.tool_serial ? String(ev.tool_serial).trim() : "",
      toolDescription: ev.tool_description ? String(ev.tool_description).trim() : "",
      notes: ev.notes ? String(ev.notes).trim() : "",
    });
  }

  return { valid: true, events: normalized };
}

export function formatIstDisplayTimestamp(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const period = get("dayPeriod").toUpperCase();
  return `${get("day")} ${get("month")} ${get("year")} · ${get("hour")}:${get("minute")} ${period}`;
}

export const TOOLING_CLARIFICATION_WINDOW_MS = 15 * 60 * 1000;

export function mergePendingToolingClarification(params: {
  pending: AiExtractionResult;
  reply: AiExtractionResult;
}): AiExtractionResult {
  const pendingEvents = extractRawToolingEvents(params.pending);
  const replyEvents = extractRawToolingEvents(params.reply);
  const pEv = pendingEvents[0] ?? {};
  const rEv = replyEvents[0] ?? {};

  const pMachine = normalizeToolingMachine(pEv.machine);
  const pTool = normalizeToolingTool(pEv.tool);
  const pAction = pEv.action && String(pEv.action).trim() ? normalizeToolingAction(pEv.action) : null;

  const pendingDateCandidate =
    typeof pEv.date === "string" && pEv.date.trim()
      ? pEv.date.trim()
      : typeof params.pending.extracted?.date === "string" && params.pending.extracted.date.trim()
        ? params.pending.extracted.date.trim()
        : null;
  const replyDateCandidate =
    typeof rEv.date === "string" && rEv.date.trim()
      ? rEv.date.trim()
      : typeof params.reply.extracted?.date === "string" && params.reply.extracted.date.trim()
        ? params.reply.extracted.date.trim()
        : null;
  // Never overwrite an already-valid date; allow reply date to fill missing OR invalid pending date.
  const mergedDate = isValidCalendarDate(pendingDateCandidate)
    ? pendingDateCandidate
    : isValidCalendarDate(replyDateCandidate)
      ? replyDateCandidate
      : (replyDateCandidate ?? pendingDateCandidate ?? null);

  // Never overwrite already-valid fields from the pending event.
  const mergedEvent: ToolingEventInput = {
    machine: pMachine ?? (rEv.machine ?? pEv.machine ?? null),
    tool: pTool ?? (rEv.tool ?? pEv.tool ?? null),
    action: pAction ?? (rEv.action ?? pEv.action ?? "REPLACED"),
    date: mergedDate,
    tool_serial: pEv.tool_serial || rEv.tool_serial || null,
    tool_description: pEv.tool_description || rEv.tool_description || null,
    notes: [pEv.notes, rEv.notes].filter(Boolean).join(" | ") || null,
  };

  return {
    category: "TOOLING",
    transcript: params.pending.transcript ?? params.reply.transcript ?? null,
    summary: `${mergedEvent.machine ?? "Unknown"} / ${mergedEvent.tool ?? "Unknown"} / ${mergedEvent.action ?? "REPLACED"}`,
    confidence: Math.max(params.pending.confidence ?? 0, params.reply.confidence ?? 0, 0.85),
    missing_or_uncertain_fields: [],
    extracted: {
      ...(params.pending.extracted ?? {}),
      date: mergedEvent.date,
      tooling_events: [mergedEvent],
    },
  };
}

export type ResolvePendingContextResult =
  | { status: "none" }
  | { status: "ambiguous"; reason: string }
  | { status: "still_incomplete"; reason: string; originalMessageId: string }
  | { status: "resolved"; originalMessageId: string; mergedExtraction: AiExtractionResult };

function decodeFirestoreJsonValue(val: unknown): unknown {
  if (!val || typeof val !== "object") return undefined;
  const v = val as Record<string, unknown>;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) {
    const arr = (v.arrayValue as { values?: unknown[] })?.values ?? [];
    return arr.map(decodeFirestoreJsonValue);
  }
  if ("mapValue" in v) {
    const fields = (v.mapValue as { fields?: Record<string, unknown> })?.fields ?? {};
    const out: Record<string, unknown> = {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = decodeFirestoreJsonValue(fv);
    }
    return out;
  }
  return undefined;
}

export async function findAndResolvePendingToolingContext(params: {
  projectId: string;
  accessToken: string;
  currentMessageId: string;
  replyExtraction: AiExtractionResult;
  nowMs?: number;
  fetchFn?: typeof fetch;
}): Promise<ResolvePendingContextResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const nowMs = params.nowMs ?? Date.now();
  const baseDoc = `projects/${params.projectId}/databases/(default)/documents`;

  // 1. Read current message to get exact sender_id and conversation_staff_id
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

  // 2. Query pending TOOLING needs_review messages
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
                  field: { fieldPath: "ai_category" },
                  op: "EQUAL",
                  value: { stringValue: "TOOLING" },
                },
              },
            ],
          },
        },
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

    const senderId = d.fields.sender_id?.stringValue ?? "";
    const convId = d.fields.conversation_staff_id?.stringValue ?? null;
    // Strict isolation: exact same sender and exact same conversation (null === null for owner general AI)
    if (senderId !== currentSenderId || convId !== currentConvId) continue;

    const createdMs = d.fields.created_at?.timestampValue
      ? Date.parse(d.fields.created_at.timestampValue)
      : NaN;
    if (!Number.isFinite(createdMs) || nowMs - createdMs > TOOLING_CLARIFICATION_WINDOW_MS) {
      continue;
    }

    const decoded = decodeFirestoreJsonValue(d.fields.ai_extracted) as AiExtractionResult | undefined;
    if (decoded && typeof decoded === "object" && decoded.category === "TOOLING") {
      candidates.push({ id: docId, extraction: decoded });
    }
  }

  if (candidates.length === 0) return { status: "none" };
  if (candidates.length > 1) {
    return {
      status: "ambiguous",
      reason: "Multiple pending tooling updates found. Please specify which machine/change you are clarifying.",
    };
  }

  const pending = candidates[0];
  const merged = mergePendingToolingClarification({
    pending: pending.extraction,
    reply: params.replyExtraction,
  });
  const check = validateToolingExtraction(merged);
  if (!check.valid) {
    return { status: "still_incomplete", reason: check.reason, originalMessageId: pending.id };
  }
  return {
    status: "resolved",
    originalMessageId: pending.id,
    mergedExtraction: merged,
  };
}

export async function reconcileAndWriteTooling(params: {
  accessToken: string;
  spreadsheetId: string;
  idempotencyKey: string;
  extraction: AiExtractionResult;
  nowIso?: string;
  fetchFn?: typeof fetch;
}): Promise<
  | {
      written: true;
      sheet: "TOOLING";
      rowNumbers: number[];
      updatedCells: string[];
      idempotencyKey: string;
    }
  | { written: false; needsReviewReason: string }
> {
  const fetchImpl = params.fetchFn ?? fetch;
  const validation = validateToolingExtraction(params.extraction);
  if (!validation.valid) {
    return { written: false, needsReviewReason: validation.reason };
  }

  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}`;
  // Inspect actual matrix coordinates dynamically; never touch P6 instruction cell or other tabs.
  const readRange = encodeURIComponent("'TOOLING'!A1:N45");
  const getRes = await fetchImpl(`${base}/values/${readRange}?valueRenderOption=FORMATTED_VALUE`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!getRes.ok) {
    throw new Error(`TOOLING read failed (${getRes.status})`);
  }

  const data = (await getRes.json()) as { values?: string[][] };
  const rows = data.values ?? [];

  // Locate header row containing "2ND PUNCH" / "TOOL" (Row 2 in client workbook)
  const headerRowIdx = rows.findIndex((r) =>
    (r ?? []).some((c) => cleanKey(String(c ?? "")) === "2ND PUNCH"),
  );
  if (headerRowIdx === -1) {
    return {
      written: false,
      needsReviewReason: "Could not locate TOOLING matrix header row (expected 2ND PUNCH in B2:N2).",
    };
  }
  const headerRow = rows[headerRowIdx] ?? [];

  const entry = formatIstDisplayTimestamp(params.nowIso ?? new Date());
  const updates: Array<{ range: string; values: string[][] }> = [];
  const rowNumbers: number[] = [];
  const updatedCells: string[] = [];

  for (let idx = 0; idx < validation.events.length; idx++) {
    const ev = validation.events[idx];
    // Only write confirmed replacements/changes to the replacement matrix.
    // REPAIRED, ADJUSTED, REMOVED, INSTALLED are preserved in Firestore ai_ledger without misrepresenting them as replacements.
    if (ev.action !== "REPLACED" && ev.action !== "CHANGED") {
      continue;
    }
    const colIdx = headerRow.findIndex((c) => normalizeToolingTool(String(c ?? "")) === ev.tool);
    if (colIdx === -1 || colIdx === 0) {
      return {
        written: false,
        needsReviewReason: `Tool column "${ev.tool}" not found in TOOLING header row.`,
      };
    }

    const rowIdx = rows.findIndex(
      (r, rIdx) => rIdx > headerRowIdx && normalizeToolingMachine(String(r?.[0] ?? "")) === ev.machine,
    );
    if (rowIdx === -1) {
      return {
        written: false,
        needsReviewReason: `Machine row "${ev.machine}" not found in TOOLING column A.`,
      };
    }

    const existingVal = String(rows[rowIdx]?.[colIdx] ?? "").trim();

    // Idempotency is enforced authoritatively in Firestore ai_ledger (ops_msg_{messageId}).
    // Keep spreadsheet cells clean and human-readable with zero internal transaction IDs.
    const newVal = existingVal ? `${existingVal}\n${entry}` : entry;
    const cellRef = `${colIndexToLetter(colIdx)}${rowIdx + 1}`;
    updates.push({
      range: `'TOOLING'!${cellRef}`,
      values: [[newVal]],
    });
    rowNumbers.push(rowIdx + 1);
    updatedCells.push(cellRef);
  }

  if (updates.length === 0) {
    return {
      written: true,
      sheet: "TOOLING",
      rowNumbers: [],
      updatedCells: [],
      idempotencyKey: params.idempotencyKey,
    };
  }

  const batchRes = await fetchImpl(`${base}/values:batchUpdate`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      valueInputOption: "USER_ENTERED",
      data: updates,
    }),
  });
  if (!batchRes.ok) {
    throw new Error(`TOOLING matrix update failed (${batchRes.status})`);
  }

  return {
    written: true,
    sheet: "TOOLING",
    rowNumbers,
    updatedCells,
    idempotencyKey: params.idempotencyKey,
  };
}
