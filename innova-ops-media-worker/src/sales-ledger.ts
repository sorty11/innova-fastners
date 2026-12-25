import type { AiExtractionResult } from "./ai";

export const SALES_LEDGER_TAB = "Sales Ledger";
export const SALES_PAYMENTS_TAB = "Sales Payments";

export async function reconcileAndWriteSales(params: {
  accessToken: string;
  spreadsheetId: string;
  idempotencyKey: string;
  extraction: AiExtractionResult;
  fetchFn?: typeof fetch;
}): Promise<{
  written: true;
  sheet: string;
  rowNumbers: number[];
  idempotencyKey: string;
}> {
  const fetchImpl = params.fetchFn ?? fetch;
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}`;
  const ext = params.extraction.extracted ?? {};
  const dateStr = String(ext.date ?? "");
  const customer = String(ext.party_name ?? "").trim();
  const items = Array.isArray(ext.items) ? ext.items : [];
  const payments = Array.isArray(ext.payments) ? ext.payments : [];

  // 1. Reconcile existing Line Refs in Sales Ledger
  const ledgerRange = encodeURIComponent(`'${SALES_LEDGER_TAB}'!A1:L2000`);
  const existingLedgerRes = await fetchImpl(
    `${base}/values/${ledgerRange}?valueRenderOption=UNFORMATTED_VALUE`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } },
  );
  if (!existingLedgerRes.ok) {
    throw new Error(`Sales Ledger read failed (${existingLedgerRes.status})`);
  }
  const ledgerRows = ((await existingLedgerRes.json()) as { values?: unknown[][] }).values ?? [];
  const existingLineRefs = new Set<string>();
  let lastSr = 0;
  for (let r = 1; r < ledgerRows.length; r++) {
    const sr = Number(ledgerRows[r]?.[0] ?? 0);
    if (Number.isFinite(sr) && sr > lastSr) lastSr = sr;
    const lineRef = String(ledgerRows[r]?.[10] ?? "").trim();
    if (lineRef) existingLineRefs.add(lineRef);
  }

  const missingItemRows: unknown[][] = [];
  const nowIso = new Date().toISOString();
  items.forEach((rawItem, idx) => {
    const lineRef = `${params.idempotencyKey}#L${idx + 1}`;
    if (existingLineRefs.has(lineRef)) return;

    const it = rawItem as Record<string, unknown>;
    const basis = String(it.pricing_basis ?? "").toUpperCase();
    const pkg = basis === "PER_BOX" ? "BOX" : "KGS";
    const boxCount = it.box_count ?? (basis === "PER_BOX" ? it.qty : "");
    const weightKg = it.weight_kg ?? (basis === "PER_KG" ? it.qty : "");
    const rate = Number(it.rate);
    const nextSr = lastSr + missingItemRows.length + 1;
    const targetRow = ledgerRows.length + missingItemRows.length + 1;
    const lineTotalFormula =
      basis === "PER_BOX" ? `=H${targetRow}*F${targetRow}` : `=H${targetRow}*G${targetRow}`;

    missingItemRows.push([
      nextSr,
      dateStr,
      customer,
      String(it.name ?? ""),
      pkg,
      boxCount === null || boxCount === undefined ? "" : boxCount,
      weightKg === null || weightKg === undefined ? "" : weightKg,
      rate,
      lineTotalFormula,
      params.idempotencyKey,
      lineRef,
      nowIso,
    ]);
  });

  const writtenRows: number[] = [];
  if (missingItemRows.length > 0) {
    const appendUrl = `${base}/values/${encodeURIComponent(`'${SALES_LEDGER_TAB}'!A:L`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
    const appendRes = await fetchImpl(appendUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values: missingItemRows }),
    });
    if (!appendRes.ok) {
      throw new Error(`Sales Ledger append failed (${appendRes.status})`);
    }
    for (let i = 0; i < missingItemRows.length; i++) {
      writtenRows.push(ledgerRows.length + i + 1);
    }
  }

  // 2. Reconcile existing Payment Refs in Sales Payments (if payments exist)
  if (payments.length > 0) {
    const pmtRange = encodeURIComponent(`'${SALES_PAYMENTS_TAB}'!A1:H2000`);
    const existingPmtRes = await fetchImpl(
      `${base}/values/${pmtRange}?valueRenderOption=UNFORMATTED_VALUE`,
      { headers: { Authorization: `Bearer ${params.accessToken}` } },
    );
    if (!existingPmtRes.ok) {
      throw new Error(`Sales Payments read failed (${existingPmtRes.status})`);
    }
    const pmtRows = ((await existingPmtRes.json()) as { values?: unknown[][] }).values ?? [];
    const existingPmtRefs = new Set<string>();
    let lastPmtSr = 0;
    for (let r = 1; r < pmtRows.length; r++) {
      const sr = Number(pmtRows[r]?.[0] ?? 0);
      if (Number.isFinite(sr) && sr > lastPmtSr) lastPmtSr = sr;
      const pRef = String(pmtRows[r]?.[6] ?? "").trim();
      if (pRef) existingPmtRefs.add(pRef);
    }

    const missingPmtRows: unknown[][] = [];
    payments.forEach((rawPmt, idx) => {
      const pRef = `${params.idempotencyKey}#P${idx + 1}`;
      if (existingPmtRefs.has(pRef)) return;
      const p = rawPmt as Record<string, unknown>;
      const amt = Number(p.amount);
      if (!Number.isFinite(amt) || amt <= 0) return;

      const isOnAccount = String(p.sale_ref ?? "").toUpperCase() === "ON_ACCOUNT";
      missingPmtRows.push([
        lastPmtSr + missingPmtRows.length + 1,
        p.date ? String(p.date) : dateStr,
        customer,
        isOnAccount ? "ON_ACCOUNT" : params.idempotencyKey,
        amt,
        p.mode ? String(p.mode).toUpperCase() : "",
        pRef,
        isOnAccount ? "UNALLOCATED_CREDIT" : "ALLOCATED",
      ]);
    });

    if (missingPmtRows.length > 0) {
      const pmtAppendUrl = `${base}/values/${encodeURIComponent(`'${SALES_PAYMENTS_TAB}'!A:H`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
      const pmtAppendRes = await fetchImpl(pmtAppendUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ values: missingPmtRows }),
      });
      if (!pmtAppendRes.ok) {
        throw new Error(`Sales Payments append failed (${pmtAppendRes.status})`);
      }
    }
  }

  return {
    written: true,
    sheet: SALES_LEDGER_TAB,
    rowNumbers: writtenRows.length > 0 ? writtenRows : [ledgerRows.length],
    idempotencyKey: params.idempotencyKey,
  };
}

export async function reconcileAndWriteCustomerPayment(params: {
  accessToken: string;
  spreadsheetId: string;
  idempotencyKey: string;
  extraction: AiExtractionResult;
  fetchFn?: typeof fetch;
}): Promise<{
  written: true;
  sheet: string;
  rowNumbers: number[];
  idempotencyKey: string;
}> {
  const fetchImpl = params.fetchFn ?? fetch;
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}`;
  const ext = params.extraction.extracted ?? {};
  const dateStr = String(ext.date ?? "");
  const customer = String(ext.party_name ?? "").trim();
  const amountReceived = Number(ext.amount_received ?? ext.total_amount);
  const mode = ext.payment_mode ? String(ext.payment_mode).toUpperCase() : "";
  const saleRef = typeof ext.sale_reference === "string" && ext.sale_reference.trim()
    ? ext.sale_reference.trim()
    : null;
  const paymentRef = `${params.idempotencyKey}#P1`;

  const pmtRange = encodeURIComponent(`'${SALES_PAYMENTS_TAB}'!A1:H2000`);
  const existingPmtRes = await fetchImpl(
    `${base}/values/${pmtRange}?valueRenderOption=UNFORMATTED_VALUE`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } },
  );
  if (!existingPmtRes.ok) {
    throw new Error(`Sales Payments read failed (${existingPmtRes.status})`);
  }
  const pmtRows = ((await existingPmtRes.json()) as { values?: unknown[][] }).values ?? [];
  let lastPmtSr = 0;
  for (let r = 1; r < pmtRows.length; r++) {
    const sr = Number(pmtRows[r]?.[0] ?? 0);
    if (Number.isFinite(sr) && sr > lastPmtSr) lastPmtSr = sr;
    const existingRef = String(pmtRows[r]?.[6] ?? "").trim();
    if (existingRef === paymentRef) {
      return {
        written: true,
        sheet: SALES_PAYMENTS_TAB,
        rowNumbers: [r + 1],
        idempotencyKey: params.idempotencyKey,
      };
    }
  }

  const row = [
    lastPmtSr + 1,
    dateStr,
    customer,
    saleRef ?? "ON_ACCOUNT",
    amountReceived,
    mode,
    paymentRef,
    saleRef ? "ALLOCATED" : "UNALLOCATED_CREDIT",
  ];

  const pmtAppendUrl = `${base}/values/${encodeURIComponent(`'${SALES_PAYMENTS_TAB}'!A:H`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  const pmtAppendRes = await fetchImpl(pmtAppendUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values: [row] }),
  });
  if (!pmtAppendRes.ok) {
    throw new Error(`Sales Payments append failed (${pmtAppendRes.status})`);
  }

  return {
    written: true,
    sheet: SALES_PAYMENTS_TAB,
    rowNumbers: [pmtRows.length + 1],
    idempotencyKey: params.idempotencyKey,
  };
}
