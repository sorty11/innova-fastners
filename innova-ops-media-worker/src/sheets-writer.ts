import type { AiExtractionResult } from "./ai";
import { reconcileAndWriteCustomerPayment, reconcileAndWriteSales } from "./sales-ledger";
import { reconcileAndWriteTooling } from "./tooling";

const MONTH_ABBR = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
] as const;

export function getMonthTokensForDate(dateIso: string): string[] {
  const parts = dateIso.split("-");
  const monthIdx = Number(parts[1]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return [];
  const abbr = MONTH_ABBR[monthIdx];
  const alts: Record<string, string[]> = {
    JAN: ["JAN", "JANUARY"],
    FEB: ["FEB", "FEBRUARY"],
    MAR: ["MAR", "MARCH"],
    APR: ["APR", "APRIL"],
    MAY: ["MAY"],
    JUN: ["JUN", "JUNE"],
    JUL: ["JUL", "JULY"],
    AUG: ["AUG", "AUGUST"],
    SEP: ["SEP", "SEPT", "SEPTEMBER"],
    OCT: ["OCT", "OCTOBER"],
    NOV: ["NOV", "NOVEMBER"],
    DEC: ["DEC", "DECEMBER"],
  };
  return alts[abbr] ?? [abbr];
}

const MONTH_WORD_RE =
  /\b(JAN|JANUARY|FEB|FEBRUARY|MAR|MARCH|APR|APRIL|MAY|JUN|JUNE|JUL|JULY|AUG|AUGUST|SEP|SEPT|SEPTEMBER|OCT|OCTOBER|NOV|NOVEMBER|DEC|DECEMBER)\b/i;

export function getMergedDividerRows(
  merges: Array<{
    startRowIndex?: number;
    endRowIndex?: number;
    startColumnIndex?: number;
    endColumnIndex?: number;
  }>,
): Set<number> {
  const rows = new Set<number>();
  for (const m of merges) {
    if ((m.endColumnIndex ?? 0) - (m.startColumnIndex ?? 0) >= 2) {
      for (let r = (m.startRowIndex ?? 0) + 1; r <= (m.endRowIndex ?? 0); r++) {
        rows.add(r);
      }
    }
  }
  return rows;
}

export function findMonthSectionBounds(params: {
  rows: string[][];
  monthTokens: string[];
  maxRowCount?: number;
  targetYear?: number;
  requireYearMatch?: boolean;
}): { startRow: number; endRow: number } | null {
  const tokenSet = new Set(params.monthTokens.map((t) => t.toUpperCase()));
  const sections: Array<{ startRow: number; endRow: number; year: number | null }> = [];
  let current: { startRow: number; year: number | null } | null = null;

  for (let r = 0; r < params.rows.length; r++) {
    const row = params.rows[r] ?? [];
    const matchedTokens: string[] = [];
    let detectedYear: number | null = null;

    for (const c of row) {
      const text = String(c ?? "").trim().toUpperCase();
      if (!text || /^\d{1,2}-[A-Z]{3,9}-\d{2,4}$/.test(text)) continue;
      const m = text.match(MONTH_WORD_RE);
      if (m?.[1]) matchedTokens.push(m[1]);
      const y = text.match(/\b(20\d{2})\b/);
      if (y?.[1]) detectedYear = Number(y[1]);
    }
    if (matchedTokens.length === 0) continue;

    if (current === null) {
      if (matchedTokens.some((t) => tokenSet.has(t))) {
        current = { startRow: r + 1, year: detectedYear };
      }
    } else {
      sections.push({ startRow: current.startRow, endRow: r, year: current.year });
      current = matchedTokens.some((t) => tokenSet.has(t))
        ? { startRow: r + 1, year: detectedYear }
        : null;
    }
  }

  if (current !== null) {
    sections.push({
      startRow: current.startRow,
      endRow: params.maxRowCount ?? params.rows.length,
      year: current.year,
    });
  }

  if (sections.length === 0) return null;

  if (params.targetYear !== undefined) {
    const yearMatches = sections.filter((s) => s.year === params.targetYear);
    if (yearMatches.length === 1) {
      return { startRow: yearMatches[0].startRow, endRow: yearMatches[0].endRow };
    }
    if (yearMatches.length > 1 || params.requireYearMatch || sections.length > 1) {
      return null;
    }
  }

  if (sections.length > 1) return null;
  return { startRow: sections[0].startRow, endRow: sections[0].endRow };
}

export function findCalculationBlockStart(params: {
  formattedRows: string[][];
  formulaRows: string[][];
  startRow: number;
  endRow: number;
  srNoCol0Based: number;
}): number | null {
  const limit = Math.min(params.endRow, params.formattedRows.length);
  for (let r = params.startRow - 1; r < limit; r++) {
    const fmtRow = params.formattedRows[r] ?? [];
    const fmlRow = params.formulaRows[r] ?? [];
    const srCell = String(fmtRow[params.srNoCol0Based] ?? "").trim();
    const isNumericSr = /^\d+$/.test(srCell);
    if (isNumericSr) continue;

    const hasAggregateFormula = fmlRow.some((c) =>
      /^=\s*(SUM|AVERAGE|COUNT|SUBTOTAL)\s*\(/i.test(String(c ?? "").trim()),
    );
    const hasTotalLabel = fmtRow.some((c) =>
      /\b(TOTAL|GRAND TOTAL|NET TOTAL|BALANCE)\b/i.test(String(c ?? "").trim()),
    );
    if (hasAggregateFormula || (hasTotalLabel && srCell === "")) {
      return r + 1;
    }
  }
  return null;
}

export function colIndexToLetter(col: number): string {
  let letter = "";
  let n = col + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

export function parseSalaryMonthLayout(params: {
  formattedRows: string[][];
  startRow: number;
  endRow: number;
}): {
  headerRow: number;
  employeeNameCol: number;
  paymentDateCol: number | null;
  paymentAmountCol: number;
} | null {
  const limit = Math.min(params.endRow, params.formattedRows.length);
  for (let r = params.startRow - 1; r < limit; r++) {
    const row = params.formattedRows[r] ?? [];
    const empCol = row.findIndex((c) => /employee\s*name|worker\s*name/i.test(String(c ?? "").trim()));
    if (empCol === -1) continue;

    const subRow = params.formattedRows[r + 1] ?? [];
    let paymentDateCol: number | null = null;
    let paymentAmountCol: number | null = null;

    // Look for "Payment Done" / "Paid" group or direct "Amount" / "Date" in header or sub-header
    for (let c = 0; c < Math.max(row.length, subRow.length); c++) {
      const h = String(row[c] ?? "").trim();
      const s = String(subRow[c] ?? "").trim();
      if (/payment\s*done|paid/i.test(h)) {
        if (/date/i.test(s)) paymentDateCol = c;
        if (/amount/i.test(s) || /^$/i.test(s)) {
          if (paymentDateCol === null && /date/i.test(String(subRow[c] ?? ""))) {
            paymentDateCol = c;
          }
        }
      }
      if (/^date$/i.test(s) && c > empCol && paymentDateCol === null) {
        paymentDateCol = c;
      }
      if (/^amount$/i.test(s) && c > empCol && paymentAmountCol === null) {
        paymentAmountCol = c;
      }
      if (/payment\s*amount|paid\s*amount/i.test(h) && paymentAmountCol === null) {
        paymentAmountCol = c;
      }
    }

    if (paymentAmountCol === null) return null;
    return {
      headerRow: r + 1,
      employeeNameCol: empCol,
      paymentDateCol,
      paymentAmountCol,
    };
  }
  return null;
}

export function isCellInMergedRange(
  row1Based: number,
  col0Based: number,
  merges: Array<{
    startRowIndex?: number;
    endRowIndex?: number;
    startColumnIndex?: number;
    endColumnIndex?: number;
  }>,
): boolean {
  const r0 = row1Based - 1;
  return merges.some(
    (m) =>
      r0 >= (m.startRowIndex ?? 0) &&
      r0 < (m.endRowIndex ?? 0) &&
      col0Based >= (m.startColumnIndex ?? 0) &&
      col0Based < (m.endColumnIndex ?? 0),
  );
}

export function findNextSafeRowInBounds(params: {
  formattedRows: string[][];
  startRow: number;
  endRow: number;
  keyCols0Based: number[];
  merges: Array<{
    startRowIndex?: number;
    endRowIndex?: number;
    startColumnIndex?: number;
    endColumnIndex?: number;
  }>;
}): number | null {
  const dividerRows = getMergedDividerRows(
    params.merges,
  );
  let lastDataRow = params.startRow - 1;
  for (let r = params.startRow - 1; r < params.endRow; r++) {
    if (dividerRows.has(r + 1)) continue;
    const row = params.formattedRows[r] ?? [];
    const hasData = params.keyCols0Based.some((c) => String(row[c] ?? "").trim() !== "");
    if (hasData) lastDataRow = r + 1;
  }
  const candidate = lastDataRow + 1;
  if (candidate > params.endRow || dividerRows.has(candidate)) return null;
  for (const c of params.keyCols0Based) {
    if (isCellInMergedRange(candidate, c, params.merges)) return null;
  }
  return candidate;
}

export type SheetWriteResult =
  | { written: true; sheet: string; rowNumbers: number[]; idempotencyKey: string }
  | { written: false; needsReviewReason: string };

export async function readLedgerEntry(params: {
  projectId: string;
  accessToken: string;
  idempotencyKey: string;
  fetchFn?: typeof fetch;
}): Promise<{ found: boolean; status?: string; sheet?: string; rowNumbers?: number[] }> {
  const fetchImpl = params.fetchFn ?? fetch;
  const url = `https://firestore.googleapis.com/v1/projects/${params.projectId}/databases/(default)/documents/ai_ledger/${encodeURIComponent(params.idempotencyKey)}`;
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (res.status === 404) return { found: false };
  if (!res.ok) throw new Error(`Ledger read failed (${res.status})`);
  const doc = (await res.json()) as {
    fields?: {
      status?: { stringValue?: string };
      sheet?: { stringValue?: string };
      row_numbers?: { arrayValue?: { values?: Array<{ integerValue?: string }> } };
    };
  };
  return {
    found: true,
    status: doc.fields?.status?.stringValue ?? "written",
    sheet: doc.fields?.sheet?.stringValue,
    rowNumbers: (doc.fields?.row_numbers?.arrayValue?.values ?? [])
      .map((v) => Number(v.integerValue))
      .filter((n) => Number.isFinite(n)),
  };
}

export async function writeLedgerEntry(params: {
  projectId: string;
  accessToken: string;
  idempotencyKey: string;
  messageId: string;
  status: "writing" | "written" | "pending_info" | "sync_failed";
  sheet: string;
  rowNumbers: number[];
  rawTranscript?: string | null;
  normalizedTranscript?: string | null;
  pendingFields?: string[];
  lastSyncError?: string | null;
  alertLevel?: "none" | "info" | "warning" | "red";
  fetchFn?: typeof fetch;
}): Promise<void> {
  const fetchImpl = params.fetchFn ?? fetch;
  const url = `https://firestore.googleapis.com/v1/projects/${params.projectId}/databases/(default)/documents/ai_ledger/${encodeURIComponent(params.idempotencyKey)}`;
  const fields: Record<string, unknown> = {
    message_id: { stringValue: params.messageId },
    status: { stringValue: params.status },
    sheet: { stringValue: params.sheet },
    row_numbers: {
      arrayValue: {
        values: params.rowNumbers.map((n) => ({ integerValue: String(n) })),
      },
    },
    updated_at: { timestampValue: new Date().toISOString() },
  };
  if (params.rawTranscript !== undefined && params.rawTranscript !== null) {
    fields.raw_transcript = { stringValue: params.rawTranscript };
  }
  if (params.normalizedTranscript !== undefined && params.normalizedTranscript !== null) {
    fields.normalized_transcript = { stringValue: params.normalizedTranscript };
  }
  if (params.pendingFields !== undefined) {
    fields.pending_fields = {
      arrayValue: {
        values: params.pendingFields.map((f) => ({ stringValue: f })),
      },
    };
  }
  if (params.lastSyncError !== undefined && params.lastSyncError !== null) {
    fields.last_sync_error = { stringValue: params.lastSyncError };
  }
  if (params.alertLevel !== undefined) {
    fields.alert_level = { stringValue: params.alertLevel };
  }
  const res = await fetchImpl(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    throw new Error(`Ledger write failed (${res.status})`);
  }
}

export async function writeTransactionToSheet(params: {
  accessToken: string;
  spreadsheetId: string;
  idempotencyKey: string;
  extraction: AiExtractionResult;
  fetchFn?: typeof fetch;
}): Promise<SheetWriteResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const { extraction, idempotencyKey } = params;
  const tabName = extraction.category;

  if (tabName === "general_chat") {
    return { written: false, needsReviewReason: `${tabName} is not writable.` };
  }

  if (tabName === "Sales") {
    return await reconcileAndWriteSales({
      accessToken: params.accessToken,
      spreadsheetId: params.spreadsheetId,
      idempotencyKey,
      extraction,
      fetchFn: fetchImpl,
    });
  }

  if (tabName === "PAYMENT_RECEIVED") {
    return await reconcileAndWriteCustomerPayment({
      accessToken: params.accessToken,
      spreadsheetId: params.spreadsheetId,
      idempotencyKey,
      extraction,
      fetchFn: fetchImpl,
    });
  }

  if (tabName === "TOOLING") {
    return await reconcileAndWriteTooling({
      accessToken: params.accessToken,
      spreadsheetId: params.spreadsheetId,
      idempotencyKey,
      extraction,
      fetchFn: fetchImpl,
    });
  }



  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}`;
  const metaRes = await fetchImpl(
    `${base}?fields=sheets(properties(sheetId,title,gridProperties),merges)`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } },
  );
  if (!metaRes.ok) throw new Error(`Sheets metadata error (${metaRes.status})`);

  const meta = (await metaRes.json()) as {
    sheets?: Array<{
      properties?: { title?: string; gridProperties?: { rowCount?: number } };
      merges?: Array<{
        startRowIndex?: number;
        endRowIndex?: number;
        startColumnIndex?: number;
        endColumnIndex?: number;
      }>;
    }>;
  };

  const sheetMeta = (meta.sheets ?? []).find((s) => s.properties?.title === tabName);
  if (!sheetMeta) {
    return { written: false, needsReviewReason: `Tab "${tabName}" not found in workbook.` };
  }

  const merges = sheetMeta.merges ?? [];
  const rowCount = Math.min(sheetMeta.properties?.gridProperties?.rowCount ?? 1000, 2000);
  const range = encodeURIComponent(`'${tabName}'!A1:AK${rowCount}`);

  const [fmtRes, fmlRes] = await Promise.all([
    fetchImpl(`${base}/values/${range}?valueRenderOption=FORMATTED_VALUE`, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    }),
    fetchImpl(`${base}/values/${range}?valueRenderOption=FORMULA`, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    }),
  ]);
  if (!fmtRes.ok || !fmlRes.ok) {
    throw new Error(`Sheets read error (${fmtRes.status}/${fmlRes.status})`);
  }

  const fmtRows = ((await fmtRes.json()) as { values?: string[][] }).values ?? [];
  const fmlRows = ((await fmlRes.json()) as { values?: string[][] }).values ?? [];

  const ext = extraction.extracted ?? {};
  const dateStr = String(ext.date ?? "");

  if (tabName === "Expense") {
    const targetRow = findNextSafeRowInBounds({
      formattedRows: fmtRows,
      startRow: 4,
      endRow: rowCount,
      keyCols0Based: [1, 2, 3, 4],
      merges,
    });
    if (!targetRow) {
      return { written: false, needsReviewReason: "No safe unmerged row available in Expense." };
    }

    const prevSr = Number(fmtRows[targetRow - 2]?.[1] ?? 0);
    const nextSr = Number.isFinite(prevSr) && prevSr > 0 ? prevSr + 1 : 1;
    const expenseAmt =
      ext.total_amount === null || ext.total_amount === undefined || ext.total_amount === ""
        ? 0
        : Number(ext.total_amount);
    const fundAmt =
      ext.fund_amount === null || ext.fund_amount === undefined || ext.fund_amount === ""
        ? 0
        : Number(ext.fund_amount);
    const desc = typeof ext.description === "string" ? ext.description.trim() : "";
    const fundSource = typeof ext.fund_source === "string" ? ext.fund_source.trim() : "";

    // B: Sr. No, C: Date, D: Expense, E: Amount, F: Fund Source, G: Fund Amount, H: Balance formula
    const existingFormulaH = String(fmlRows[targetRow - 1]?.[7] ?? "").trim();
    let balanceFormula = existingFormulaH;
    if (!balanceFormula.startsWith("=")) {
      if (expenseAmt > 0 && fundAmt > 0) {
        balanceFormula = `=H${targetRow - 1}+G${targetRow}-E${targetRow}`;
      } else if (fundAmt > 0) {
        balanceFormula = `=H${targetRow - 1}+G${targetRow}`;
      } else {
        balanceFormula = `=H${targetRow - 1}-E${targetRow}`;
      }
    }

    const writeRange = encodeURIComponent(`'Expense'!B${targetRow}:H${targetRow}`);
    const putRes = await fetchImpl(
      `${base}/values/${writeRange}?valueInputOption=USER_ENTERED`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          values: [[
            nextSr,
            dateStr,
            desc,
            expenseAmt > 0 ? expenseAmt : "",
            fundSource,
            fundAmt > 0 ? fundAmt : "",
            balanceFormula,
          ]],
        }),
      },
    );
    if (!putRes.ok) throw new Error(`Expense write failed (${putRes.status})`);
    return { written: true, sheet: "Expense", rowNumbers: [targetRow], idempotencyKey };
  }



  if (tabName === "Purchase") {
    const items = Array.isArray(ext.items) ? ext.items : [];
    const firstRow = findNextSafeRowInBounds({
      formattedRows: fmtRows,
      startRow: 3,
      endRow: rowCount,
      keyCols0Based: [0, 1, 2, 3],
      merges,
    });
    if (!firstRow || firstRow + items.length - 1 > rowCount) {
      return { written: false, needsReviewReason: "No safe row block available in Purchase." };
    }

    const prevSr = Number(fmtRows[firstRow - 2]?.[0] ?? 0);
    const nextSr = Number.isFinite(prevSr) && prevSr > 0 ? prevSr + 1 : 1;
    const lastRow = firstRow + items.length - 1;
    const payments = Array.isArray(ext.payments) ? ext.payments : [];
    const rowNumbers: number[] = [];
    const dataUpdates: Array<{ range: string; values: unknown[][] }> = [];

    items.forEach((rawItem, idx) => {
      const r = firstRow + idx;
      rowNumbers.push(r);
      const it = rawItem as Record<string, unknown>;
      const qty = Number(it.qty);
      const rate = Number(it.rate);
      const pmt = (payments[idx] ?? null) as Record<string, unknown> | null;

      dataUpdates.push({
        range: `'Purchase'!A${r}:N${r}`,
        values: [[
          idx === 0 ? nextSr : "",
          idx === 0 ? dateStr : "",
          idx === 0 ? String(ext.party_name ?? "") : "",
          String(it.name ?? ""),
          qty,
          rate,
          `=F${r}*E${r}`,
          `=G${r}*18%`,
          `=H${r}+G${r}`,
          idx === items.length - 1 ? `=SUM(I${firstRow}:I${lastRow})` : "",
          pmt?.date ? String(pmt.date) : "",
          pmt?.amount ? Number(pmt.amount) : "",
          pmt?.mode ? String(pmt.mode).toUpperCase() : "",
          "",
        ]],
      });
    });

    const batchRes = await fetchImpl(`${base}/values:batchUpdate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ valueInputOption: "USER_ENTERED", data: dataUpdates }),
    });
    if (!batchRes.ok) throw new Error(`Purchase write failed (${batchRes.status})`);
    return { written: true, sheet: "Purchase", rowNumbers, idempotencyKey };
  }

  if (tabName === "Present Sheet") {
    const bounds = findMonthSectionBounds({
      rows: fmtRows,
      monthTokens: getMonthTokensForDate(dateStr),
      maxRowCount: rowCount,
    });
    if (!bounds) {
      return { written: false, needsReviewReason: `Month section for ${dateStr} not found in Present Sheet.` };
    }
    const dayNum = Number(dateStr.split("-")[2]);
    let dayHeaderRowIdx = -1;
    let workerNameCol = 1;
    let dayColIdx = -1;

    for (let r = bounds.startRow - 1; r < Math.min(bounds.startRow + 4, bounds.endRow); r++) {
      const row = fmtRows[r] ?? [];
      const foundDayCol = row.findIndex((c, idx) => idx >= 2 && idx <= 33 && Number(String(c).trim()) === dayNum);
      if (foundDayCol !== -1) {
        dayHeaderRowIdx = r;
        dayColIdx = foundDayCol;
        const nameIdx = row.findIndex((c) => /name\s*of\s*worker|worker\s*name/i.test(String(c ?? "").trim()));
        if (nameIdx !== -1) workerNameCol = nameIdx;
        break;
      }
    }

    if (dayHeaderRowIdx === -1 || dayColIdx < 3 || dayColIdx > 33) {
      return { written: false, needsReviewReason: `Day ${dayNum} column not found in Present Sheet.` };
    }

    const attList = Array.isArray(ext.attendance) ? ext.attendance : [];
    const dataUpdates: Array<{ range: string; values: unknown[][] }> = [];
    const updatedRows: number[] = [];

    for (const entry of attList) {
      const e = entry as Record<string, unknown>;
      const targetName = String(e.staff_name ?? "").trim().toUpperCase();
      const matches: number[] = [];
      for (let r = dayHeaderRowIdx + 2; r < bounds.endRow; r++) {
        const rowName = String(fmtRows[r]?.[workerNameCol] ?? "").trim().toUpperCase();
        if (rowName && rowName === targetName) {
          matches.push(r + 1);
        }
      }
      if (matches.length === 0) {
        return { written: false, needsReviewReason: `Worker "${targetName}" not found in Present Sheet.` };
      }
      if (matches.length > 1) {
        return { written: false, needsReviewReason: `Ambiguous worker "${targetName}" in Present Sheet.` };
      }
      const matchedRow = matches[0];
      if (isCellInMergedRange(matchedRow, dayColIdx, merges)) {
        return { written: false, needsReviewReason: `Target cell in Present Sheet is merged.` };
      }
      if (String(fmlRows[matchedRow - 1]?.[dayColIdx] ?? "").trim().startsWith("=")) {
        return { written: false, needsReviewReason: `Target cell in Present Sheet contains a formula.` };
      }
      if (String(fmtRows[matchedRow - 1]?.[dayColIdx] ?? "").trim() !== "") {
        return {
          written: false,
          needsReviewReason: `Attendance cell for "${targetName}" on day ${dayNum} is already populated.`,
        };
      }
      updatedRows.push(matchedRow);
      dataUpdates.push({
        range: `'Present Sheet'!${colIndexToLetter(dayColIdx)}${matchedRow}`,
        values: [[String(e.status ?? "").toUpperCase()]],
      });
    }

    const batchRes = await fetchImpl(`${base}/values:batchUpdate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ valueInputOption: "USER_ENTERED", data: dataUpdates }),
    });
    if (!batchRes.ok) throw new Error(`Present Sheet write failed (${batchRes.status})`);
    return { written: true, sheet: "Present Sheet", rowNumbers: updatedRows, idempotencyKey };
  }

  if (tabName === "SALARY") {
    const targetYear = Number(dateStr.split("-")[0]);
    const bounds = findMonthSectionBounds({
      rows: fmtRows,
      monthTokens: getMonthTokensForDate(dateStr),
      maxRowCount: rowCount,
      targetYear: Number.isFinite(targetYear) ? targetYear : undefined,
      requireYearMatch: true,
    });
    if (!bounds) {
      return {
        written: false,
        needsReviewReason: `Year-qualified month section for ${dateStr} not found in SALARY.`,
      };
    }

    const layout = parseSalaryMonthLayout({
      formattedRows: fmtRows,
      startRow: bounds.startRow,
      endRow: bounds.endRow,
    });
    if (!layout) {
      return {
        written: false,
        needsReviewReason: `Could not unambiguously parse SALARY header layout for ${dateStr}.`,
      };
    }

    const empName = String(ext.party_name ?? "").trim().toUpperCase();
    const matches: number[] = [];
    for (let r = layout.headerRow; r < bounds.endRow; r++) {
      const rowName = String(fmtRows[r]?.[layout.employeeNameCol] ?? "").trim().toUpperCase();
      if (rowName && rowName === empName) {
        matches.push(r + 1);
      }
    }
    if (matches.length === 0) {
      return { written: false, needsReviewReason: `Employee "${empName}" not found in SALARY month section.` };
    }
    if (matches.length > 1) {
      return { written: false, needsReviewReason: `Ambiguous employee "${empName}" in SALARY month section.` };
    }
    const matchedRow = matches[0];

    if (
      isCellInMergedRange(matchedRow, layout.paymentAmountCol, merges) ||
      String(fmlRows[matchedRow - 1]?.[layout.paymentAmountCol] ?? "").trim().startsWith("=")
    ) {
      return { written: false, needsReviewReason: `SALARY payment cell is merged or contains a formula.` };
    }

    const dataUpdates: Array<{ range: string; values: unknown[][] }> = [
      {
        range: `'SALARY'!${colIndexToLetter(layout.paymentAmountCol)}${matchedRow}`,
        values: [[Number(ext.total_amount)]],
      },
    ];
    if (
      layout.paymentDateCol !== null &&
      !isCellInMergedRange(matchedRow, layout.paymentDateCol, merges) &&
      !String(fmlRows[matchedRow - 1]?.[layout.paymentDateCol] ?? "").trim().startsWith("=")
    ) {
      dataUpdates.push({
        range: `'SALARY'!${colIndexToLetter(layout.paymentDateCol)}${matchedRow}`,
        values: [[dateStr]],
      });
    }

    const batchRes = await fetchImpl(`${base}/values:batchUpdate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ valueInputOption: "USER_ENTERED", data: dataUpdates }),
    });
    if (!batchRes.ok) throw new Error(`SALARY write failed (${batchRes.status})`);
    return { written: true, sheet: "SALARY", rowNumbers: [matchedRow], idempotencyKey };
  }

  return { written: false, needsReviewReason: `Unsupported tab: ${tabName}` };
}
