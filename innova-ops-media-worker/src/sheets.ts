export const TARGET_TABS = [
  "Expense",
  "Sales",
  "Purchase",
  "SALARY",
  "Present Sheet",
  "TOOLING",
] as const;

export type TabInspection = {
  title: string;
  sheetId: number | null;
  found: boolean;
  gridProperties: {
    rowCount: number;
    columnCount: number;
    frozenRowCount: number;
    frozenColumnCount: number;
  } | null;
  firstPopulatedRow: number | null;
  lastPopulatedRow: number | null;
  totalNonEmptyRows: number;
  blankRowGaps: Array<{ startRow: number; endRow: number }>;
  sectionHeaders: Array<{ row: number; values: string[] }>;
  formulaColumns: Array<{ col: string; formulaCount: number; sampleFormula: string }>;
  manualColumns: Array<{ col: string; nonEmptyCount: number }>;
  mergedRangesCount: number;
  mergedRangesSample: string[];
  headerRowsFormatted: Array<{ row: number; values: string[] }>;
  tailRowsFormatted: Array<{ row: number; values: string[] }>;
  tailRowsFormulas: Array<{ row: number; values: string[] }>;
};

export type WorkbookInspectionResult = {
  spreadsheetId: string;
  spreadsheetTitle: string;
  allSheetTitles: string[];
  tabs: TabInspection[];
};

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

function isRowNonEmpty(row: unknown[] | undefined): boolean {
  if (!row || row.length === 0) return false;
  return row.some((cell) => String(cell ?? "").trim() !== "");
}

async function fetchSheetChunks(params: {
  baseUrl: string;
  accessToken: string;
  title: string;
  rowCount: number;
  colCount: number;
  chunkSize?: number;
  fetchFn?: typeof fetch;
}): Promise<{ formatted: string[][]; formulas: string[][] }> {
  const fetchImpl = params.fetchFn ?? fetch;
  const chunkSize = params.chunkSize ?? 500;
  const maxCol = colIndexToLetter(Math.max(0, Math.min(params.colCount - 1, 51))); // up to AZ
  const formatted: string[][] = [];
  const formulas: string[][] = [];

  for (let start = 1; start <= params.rowCount; start += chunkSize) {
    const end = Math.min(params.rowCount, start + chunkSize - 1);
    const range = encodeURIComponent(`'${params.title}'!A${start}:${maxCol}${end}`);
    const [fmtRes, fmlRes] = await Promise.all([
      fetchImpl(
        `${params.baseUrl}/values:batchGet?ranges=${range}&valueRenderOption=FORMATTED_VALUE`,
        { headers: { Authorization: `Bearer ${params.accessToken}` } },
      ),
      fetchImpl(
        `${params.baseUrl}/values:batchGet?ranges=${range}&valueRenderOption=FORMULA`,
        { headers: { Authorization: `Bearer ${params.accessToken}` } },
      ),
    ]);

    const fmtText = await fmtRes.text();
    const fmlText = await fmlRes.text();
    if (!fmtRes.ok || !fmlRes.ok) {
      throw new Error(`SHEETS_RANGE_ERROR (${fmtRes.status}/${fmlRes.status}) on ${params.title}`);
    }

    const fmtJson = JSON.parse(fmtText) as { valueRanges?: Array<{ values?: string[][] }> };
    const fmlJson = JSON.parse(fmlText) as { valueRanges?: Array<{ values?: string[][] }> };

    const fmtRows = fmtJson.valueRanges?.[0]?.values ?? [];
    const fmlRows = fmlJson.valueRanges?.[0]?.values ?? [];

    for (let i = 0; i < end - start + 1; i++) {
      formatted.push((fmtRows[i] ?? []).map((v) => String(v ?? "")));
      formulas.push((fmlRows[i] ?? []).map((v) => String(v ?? "")));
    }
  }

  return { formatted, formulas };
}

export async function inspectWorkbookStructure(params: {
  accessToken: string;
  spreadsheetId: string;
  tabs?: readonly string[];
  fetchFn?: typeof fetch;
}): Promise<WorkbookInspectionResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}`;
  const metaRes = await fetchImpl(
    `${base}?fields=properties.title,sheets(properties(sheetId,title,gridProperties),merges)`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } },
  );

  const metaText = await metaRes.text();
  if (!metaRes.ok) {
    throw new Error(`SHEETS_METADATA_ERROR (${metaRes.status}): ${metaText.slice(0, 200)}`);
  }

  let meta: {
    properties?: { title?: string };
    sheets?: Array<{
      properties?: {
        sheetId?: number;
        title?: string;
        gridProperties?: {
          rowCount?: number;
          columnCount?: number;
          frozenRowCount?: number;
          frozenColumnCount?: number;
        };
      };
      merges?: Array<{
        startRowIndex?: number;
        endRowIndex?: number;
        startColumnIndex?: number;
        endColumnIndex?: number;
      }>;
    }>;
  };
  try {
    meta = JSON.parse(metaText);
  } catch {
    throw new Error("SHEETS_METADATA_ERROR: Google Sheets API returned non-JSON metadata.");
  }

  const sheetMap = new Map(
    (meta.sheets ?? []).map((s) => [s.properties?.title ?? "", s]),
  );

  const allTitles = Array.from(sheetMap.keys()).filter(Boolean);
  const requestedTabs = params.tabs ?? allTitles;
  const tabs: TabInspection[] = [];

  for (const title of requestedTabs) {
    const sheet = sheetMap.get(title);
    if (!sheet) {
      tabs.push({
        title,
        sheetId: null,
        found: false,
        gridProperties: null,
        firstPopulatedRow: null,
        lastPopulatedRow: null,
        totalNonEmptyRows: 0,
        blankRowGaps: [],
        sectionHeaders: [],
        formulaColumns: [],
        manualColumns: [],
        mergedRangesCount: 0,
        mergedRangesSample: [],
        headerRowsFormatted: [],
        tailRowsFormatted: [],
        tailRowsFormulas: [],
      });
      continue;
    }

    const gp = sheet.properties?.gridProperties;
    const rowCount = gp?.rowCount ?? 1000;
    const colCount = gp?.columnCount ?? 26;
    const { formatted, formulas } = await fetchSheetChunks({
      baseUrl: base,
      accessToken: params.accessToken,
      title,
      rowCount,
      colCount,
      fetchFn: fetchImpl,
    });

    let firstPopulatedRow: number | null = null;
    let lastPopulatedRow: number | null = null;
    let totalNonEmptyRows = 0;

    for (let r = 0; r < formatted.length; r++) {
      if (isRowNonEmpty(formatted[r]) || isRowNonEmpty(formulas[r])) {
        if (firstPopulatedRow === null) firstPopulatedRow = r + 1;
        lastPopulatedRow = r + 1;
        totalNonEmptyRows += 1;
      }
    }

    // Detect blank row gaps between first and last populated rows
    const blankRowGaps: Array<{ startRow: number; endRow: number }> = [];
    if (firstPopulatedRow !== null && lastPopulatedRow !== null) {
      let gapStart: number | null = null;
      for (let r = firstPopulatedRow - 1; r <= lastPopulatedRow - 1; r++) {
        const empty = !isRowNonEmpty(formatted[r]) && !isRowNonEmpty(formulas[r]);
        if (empty && gapStart === null) {
          gapStart = r + 1;
        } else if (!empty && gapStart !== null) {
          blankRowGaps.push({ startRow: gapStart, endRow: r });
          gapStart = null;
        }
      }
    }

    // Detect formula vs manual columns and section headers
    const formulaCols = new Map<number, { count: number; sample: string }>();
    const manualCols = new Map<number, number>();
    const sectionHeaders: Array<{ row: number; values: string[] }> = [];

    const endIdx = lastPopulatedRow ?? 0;
    for (let r = 0; r < endIdx; r++) {
      const fmtRow = formatted[r] ?? [];
      const fmlRow = formulas[r] ?? [];
      const nonEmptyCells = fmtRow.map((v) => v.trim()).filter(Boolean);

      const merges = sheet.merges ?? [];
      const mergedRows = new Set<number>();
      for (const m of merges) {
        if ((m.endColumnIndex ?? 0) - (m.startColumnIndex ?? 0) >= 2) {
          for (let mr = (m.startRowIndex ?? 0) + 1; mr <= (m.endRowIndex ?? 0); mr++) {
            mergedRows.add(mr);
          }
        }
      }

      if (
        nonEmptyCells.some((v) =>
          /\b(JAN|JANUARY|FEB|FEBRUARY|MAR|MARCH|APR|APRIL|MAY|JUN|JUNE|JUL|JULY|AUG|AUGUST|SEP|SEPT|SEPTEMBER|OCT|OCTOBER|NOV|NOVEMBER|DEC|DECEMBER|SR\.?\s*NO\.?|NAME OF WORKER|EMPLOYEE NAME|DATE)\b/i.test(
            v,
          ),
        ) ||
        (mergedRows.has(r + 1) && nonEmptyCells.length > 0 && nonEmptyCells.length <= 4)
      ) {
        sectionHeaders.push({ row: r + 1, values: fmtRow.slice(0, 15) });
      }

      const maxRowCol = Math.max(fmtRow.length, fmlRow.length);
      for (let c = 0; c < maxRowCol; c++) {
        const fml = (fmlRow[c] ?? "").trim();
        const fmt = (fmtRow[c] ?? "").trim();
        if (fml.startsWith("=")) {
          const prev = formulaCols.get(c);
          if (!prev) formulaCols.set(c, { count: 1, sample: fml });
          else prev.count += 1;
        } else if (fmt !== "") {
          manualCols.set(c, (manualCols.get(c) ?? 0) + 1);
        }
      }
    }

    const merges = sheet.merges ?? [];
    const headerRowsFormatted: Array<{ row: number; values: string[] }> = [];
    for (let r = 0; r < Math.min(5, endIdx); r++) {
      if (isRowNonEmpty(formatted[r])) {
        headerRowsFormatted.push({ row: r + 1, values: formatted[r] });
      }
    }

    const tailRowsFormatted: Array<{ row: number; values: string[] }> = [];
    const tailRowsFormulas: Array<{ row: number; values: string[] }> = [];
    if (lastPopulatedRow !== null) {
      for (let r = Math.max(0, lastPopulatedRow - 5); r < lastPopulatedRow; r++) {
        tailRowsFormatted.push({ row: r + 1, values: formatted[r] ?? [] });
        tailRowsFormulas.push({ row: r + 1, values: formulas[r] ?? [] });
      }
    }

    tabs.push({
      title,
      sheetId: sheet.properties?.sheetId ?? null,
      found: true,
      gridProperties: {
        rowCount,
        columnCount: colCount,
        frozenRowCount: gp?.frozenRowCount ?? 0,
        frozenColumnCount: gp?.frozenColumnCount ?? 0,
      },
      firstPopulatedRow,
      lastPopulatedRow,
      totalNonEmptyRows,
      blankRowGaps: blankRowGaps.slice(0, 25),
      sectionHeaders: sectionHeaders.slice(0, 30),
      formulaColumns: Array.from(formulaCols.entries()).map(([c, info]) => ({
        col: colIndexToLetter(c),
        formulaCount: info.count,
        sampleFormula: info.sample,
      })),
      manualColumns: Array.from(manualCols.entries()).map(([c, count]) => ({
        col: colIndexToLetter(c),
        nonEmptyCount: count,
      })),
      mergedRangesCount: merges.length,
      mergedRangesSample: merges.slice(0, 20).map((m) => {
        const sCol = colIndexToLetter(m.startColumnIndex ?? 0);
        const eCol = colIndexToLetter(Math.max(0, (m.endColumnIndex ?? 1) - 1));
        return `${sCol}${(m.startRowIndex ?? 0) + 1}:${eCol}${m.endRowIndex ?? 1}`;
      }),
      headerRowsFormatted,
      tailRowsFormatted,
      tailRowsFormulas,
    });
  }

  return {
    spreadsheetId: params.spreadsheetId,
    spreadsheetTitle: meta.properties?.title ?? "",
    allSheetTitles: Array.from(sheetMap.keys()).filter(Boolean),
    tabs,
  };
}

export async function checkIdempotencyKeyInSheet(params: {
  accessToken: string;
  spreadsheetId: string;
  sheetName: string;
  idempotencyKey: string;
}): Promise<{ found: boolean; rowNumber: number | null }> {
  const range = encodeURIComponent(`'${params.sheetName}'!A1:AZ2000`);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}/values/${range}?valueRenderOption=UNFORMATTED_VALUE`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Idempotency check failed (${res.status})`);
  }
  const data = (await res.json()) as { values?: unknown[][] };
  const rows = data.values ?? [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].some((cell) => String(cell ?? "").includes(params.idempotencyKey))) {
      return { found: true, rowNumber: i + 1 };
    }
  }
  return { found: false, rowNumber: null };
}
