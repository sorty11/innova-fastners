import { describe, expect, it } from "vitest";
import {
  acquireAiProcessingLock,
  callGemini25Flash,
  encodeFirestoreValue,
  GEMINI_MODEL,
  STALE_LOCK_MS,
  transcribeVoiceAudio,
} from "./ai";
import { createServiceAccountJwt } from "./google-auth";
import { checkIdempotencyKeyInSheet, inspectWorkbookStructure } from "./sheets";
import { authorizeMediaAccess, TWENTY_FOUR_HOURS_MS } from "./media-auth";
import {
  findCalculationBlockStart,
  findMonthSectionBounds,
  getMergedDividerRows,
  getMonthTokensForDate,
  isCellInMergedRange,
  parseSalaryMonthLayout,
  readLedgerEntry,
  writeTransactionToSheet,
} from "./sheets-writer";
import { validateExtractionForSheet } from "./validation";

describe("Innova Ops AI Worker — Atomic Processing Lock", () => {
  it("acquires lock once and rejects concurrent race with 409", async () => {
    let commitCount = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(":commit")) {
        commitCount += 1;
        if (commitCount === 1) {
          return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION" } }), { status: 409 });
      }
      return new Response(
        JSON.stringify({
          updateTime: "2026-12-17T07:00:00Z",
          fields: {
            ai_status: { stringValue: "idle" },
            body: { stringValue: "Paid 500 cash for diesel" },
          },
        }),
        { status: 200 },
      );
    };

    const [r1, r2] = await Promise.all([
      acquireAiProcessingLock({ projectId: "p1", accessToken: "t1", messageId: "m1", fetchFn: mockFetch }),
      acquireAiProcessingLock({ projectId: "p1", accessToken: "t1", messageId: "m1", fetchFn: mockFetch }),
    ]);

    expect([r1.acquired, r2.acquired].sort()).toEqual([false, true]);
    const loser = r1.acquired ? r2 : r1;
    expect(loser.acquired).toBe(false);
    if (!loser.acquired) expect(loser.reason).toBe("concurrent_lock");
  });

  it("blocks active processing lock within stale window and recovers stale lock", async () => {
    const nowMs = Date.UTC(2026, 11, 17, 8, 0, 0);
    const freshTs = new Date(nowMs - 30_000).toISOString();
    const staleTs = new Date(nowMs - STALE_LOCK_MS - 10_000).toISOString();

    const freshFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          updateTime: "2026-12-17T07:59:30Z",
          fields: {
            ai_status: { stringValue: "processing" },
            ai_updated_at: { timestampValue: freshTs },
          },
        }),
        { status: 200 },
      );

    const freshResult = await acquireAiProcessingLock({
      projectId: "p1",
      accessToken: "t1",
      messageId: "m1",
      nowMs,
      fetchFn: freshFetch,
    });
    expect(freshResult).toEqual({ acquired: false, reason: "processing" });

    const staleFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(":commit")) {
        return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          updateTime: "2026-12-17T07:57:00Z",
          fields: {
            ai_status: { stringValue: "processing" },
            ai_updated_at: { timestampValue: staleTs },
            body: { stringValue: "Retry me" },
          },
        }),
        { status: 200 },
      );
    };

    const staleResult = await acquireAiProcessingLock({
      projectId: "p1",
      accessToken: "t1",
      messageId: "m1",
      nowMs,
      fetchFn: staleFetch,
    });
    expect(staleResult.acquired).toBe(true);
  });

  it("encodes Date as Firestore timestampValue", () => {
    const d = new Date("2026-12-17T08:00:00.000Z");
    expect(encodeFirestoreValue(d)).toEqual({ timestampValue: "2026-12-17T08:00:00.000Z" });
  });
});

describe("Innova Ops AI Worker — Service Account JWT & Sheets Idempotency", () => {
  it("signs a valid RS256 JWT using Web Crypto", async () => {
    const keyPair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
    const b64 = btoa(String.fromCharCode(...new Uint8Array(pkcs8)));
    const pem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;

    const jwt = await createServiceAccountJwt({
      clientEmail: "test@innova-ops-614b7.iam.gserviceaccount.com",
      privateKeyPem: pem,
      scopes: ["https://www.googleapis.com/auth/datastore"],
      nowSeconds: 1700000000,
    });

    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
  });

  it("detects existing ops_msg_<id> row in sheet to prevent duplicate append", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          values: [
            ["Date", "Particulars", "Amount", "Ref"],
            ["2026-12-17", "Diesel", 500, "ops_msg_abc123"],
          ],
        }),
        { status: 200 },
      );

    try {
      const res = await checkIdempotencyKeyInSheet({
        accessToken: "t",
        spreadsheetId: "sheet1",
        sheetName: "Expense",
        idempotencyKey: "ops_msg_abc123",
      });
      expect(res).toEqual({ found: true, rowNumber: 2 });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("inspects full used range with formula, blank gap, and tail row detection", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("fields=properties.title")) {
        return new Response(
          JSON.stringify({
            properties: { title: "Innova Fastners" },
            sheets: [
              {
                properties: {
                  sheetId: 0,
                  title: "Expense",
                  gridProperties: { rowCount: 6, columnCount: 8, frozenRowCount: 2, frozenColumnCount: 0 },
                },
                merges: [{ startRowIndex: 3, endRowIndex: 4, startColumnIndex: 3, endColumnIndex: 6 }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("valueRenderOption=FORMULA")) {
        return new Response(
          JSON.stringify({
            valueRanges: [
              {
                values: [
                  [],
                  ["", "Sr. No", "DATE", "Expense", "Amount", "Fund Source", "Amount", "Balance"],
                  [],
                  ["", 1, 45658, "AUTO BHADA", 300, "31-12-2024 BALANCE", 18380, "=G4-E4"],
                  [],
                  ["", 2, 45659, "HAMLI", 50, "", "", "=H4-E6"],
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          valueRanges: [
            {
              values: [
                [],
                ["", "Sr. No", "DATE", "Expense", "Amount", "Fund Source", "Amount", "Balance"],
                [],
                ["", "1", "1-Jan-2025", "AUTO BHADA", "300", "31-12-2024 BALANCE", "18380", "18080"],
                [],
                ["", "2", "2-Jan-2025", "HAMLI", "50", "", "", "18030"],
              ],
            },
          ],
        }),
        { status: 200 },
      );
    };

    const result = await inspectWorkbookStructure({
      accessToken: "t",
      spreadsheetId: "s1",
      tabs: ["Expense"],
      fetchFn: mockFetch,
    });

    const exp = result.tabs[0];
    expect(exp.found).toBe(true);
    expect(exp.firstPopulatedRow).toBe(2);
    expect(exp.lastPopulatedRow).toBe(6);
    expect(exp.totalNonEmptyRows).toBe(3);
    expect(exp.blankRowGaps).toEqual([
      { startRow: 3, endRow: 3 },
      { startRow: 5, endRow: 5 },
    ]);
    expect(exp.formulaColumns).toEqual([{ col: "H", formulaCount: 2, sampleFormula: "=G4-E4" }]);
    expect(exp.mergedRangesSample).toEqual(["D4:F4"]);
  });
});

describe("Innova Ops AI — Extraction Validation & Safe Sheets Writer", () => {
  it("validates all categories, flags uncertain/TOOLING as needs_review, and ignores general_chat", () => {
    expect(
      validateExtractionForSheet({
        category: "general_chat",
        transcript: null,
        summary: "Good morning",
        confidence: 0.99,
        missing_or_uncertain_fields: [],
        extracted: {},
      }),
    ).toEqual({ valid: false, status: "ignored", reason: "General conversation" });

    expect(
      validateExtractionForSheet({
        category: "TOOLING",
        transcript: null,
        summary: "Issued 2 dies",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-12-17" },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });

    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: "Diesel ke paise diye",
        summary: "Paid for diesel",
        confidence: 0.9,
        missing_or_uncertain_fields: ["total_amount"],
        extracted: { date: "2026-12-17", description: "Diesel", total_amount: null },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });

    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: "500 diesel cash",
        summary: "Diesel 500 cash",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-12-17", description: "Diesel", total_amount: 500 },
      }),
    ).toEqual({ valid: true });

    expect(
      validateExtractionForSheet({
        category: "Present Sheet",
        transcript: null,
        summary: "Arjun present",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-12-17", attendance: [{ staff_name: "ARJUN", status: "P" }] },
      }),
    ).toEqual({ valid: true });
  });

  it("detects monthly sections and merged cells accurately", () => {
    const rows = [
      [],
      ["", "", "", "", "JAN"],
      ["SR. No.", "Date"],
      ["1", "1-Jan-2025"],
      ["", "", "", "", "FEB"],
      ["SR. No.", "Date"],
      ["1", "1-Feb-2025"],
    ];
    expect(findMonthSectionBounds({ rows, monthTokens: getMonthTokensForDate("2025-01-15") })).toEqual({
      startRow: 2,
      endRow: 4,
    });
    expect(findMonthSectionBounds({ rows, monthTokens: getMonthTokensForDate("2025-02-10") })).toEqual({
      startRow: 5,
      endRow: 7,
    });
    expect(
      isCellInMergedRange(2, 4, [{ startRowIndex: 1, endRowIndex: 2, startColumnIndex: 4, endColumnIndex: 6 }]),
    ).toBe(true);
  });

  it("writes Expense preserving running balance formula and recovers from ledger", async () => {
    let writtenBody: unknown = null;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("ai_ledger")) {
        return new Response(
          JSON.stringify({
            fields: {
              sheet: { stringValue: "Expense" },
              row_numbers: { arrayValue: { values: [{ integerValue: "5" }] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("fields=sheets")) {
        return new Response(
          JSON.stringify({
            sheets: [{ properties: { title: "Expense", gridProperties: { rowCount: 10 } }, merges: [] }],
          }),
          { status: 200 },
        );
      }
      if (init?.method === "PUT") {
        writtenBody = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ updatedRange: "'Expense'!B5:H5" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          values: [
            [],
            ["", "Sr. No", "DATE", "Expense", "Amount", "Fund Source", "Amount", "Balance"],
            [],
            ["", "1", "1-Jan-2025", "AUTO BHADA", "300", "31-12-2024 BALANCE", "18380", "18080"],
          ],
        }),
        { status: 200 },
      );
    };

    const ledger = await readLedgerEntry({
      projectId: "p1",
      accessToken: "t",
      idempotencyKey: "ops_msg_m1",
      fetchFn: mockFetch,
    });
    expect(ledger).toEqual({ found: true, status: "written", sheet: "Expense", rowNumbers: [5] });

    const res = await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_m2",
      extraction: {
        category: "Expense",
        transcript: null,
        summary: "Hamli 50",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-17",
          description: "HAMLI",
          total_amount: 50,
          payment_mode: "cash",
          fund_source: null,
          fund_amount: null,
        },
      },
      fetchFn: mockFetch,
    });
    expect(res).toEqual({ written: true, sheet: "Expense", rowNumbers: [5], idempotencyKey: "ops_msg_m2" });
    // payment_mode must NOT substitute for missing fund_source
    expect(writtenBody).toEqual({ values: [[2, "2026-12-17", "HAMLI", 50, "", "", "=H4-E5"]] });
  });

  it("handles Expense fund_source, incoming fund_amount, missing/ambiguous direction, and balance formulas", async () => {
    const writtenPayloads: unknown[] = [];
    const expFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("fields=sheets")) {
        return new Response(
          JSON.stringify({
            sheets: [{ properties: { title: "Expense", gridProperties: { rowCount: 10 } }, merges: [] }],
          }),
          { status: 200 },
        );
      }
      if (init?.method === "PUT") {
        writtenPayloads.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ updatedRange: "'Expense'!B5:H5" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          values: [
            [],
            ["", "Sr. No", "DATE", "Expense", "Amount", "Fund Source", "Amount", "Balance"],
            [],
            ["", "1", "1-Jan-2025", "AUTO BHADA", "300", "31-12-2024 BALANCE", "18380", "18080"],
          ],
        }),
        { status: 200 },
      );
    };

    // 1. Outgoing ₹1 with fund_source: "TEST" -> F="TEST", G="", H="=H4-E5"
    await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_exp1",
      extraction: {
        category: "Expense",
        transcript: null,
        summary: "Test Rs 1",
        confidence: 0.99,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-17",
          description: "TEST ONLY",
          total_amount: 1,
          payment_mode: "cash",
          fund_source: "TEST",
          fund_amount: null,
        },
      },
      fetchFn: expFetch,
    });
    expect(writtenPayloads[0]).toEqual({
      values: [[2, "2026-12-17", "TEST ONLY", 1, "TEST", "", "=H4-E5"]],
    });

    // 2. Incoming ₹500 with fund_source: "BANK" -> E="", F="BANK", G=500, H="=H4+G5"
    await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_exp2",
      extraction: {
        category: "Expense",
        transcript: null,
        summary: "Bank top-up 500",
        confidence: 0.99,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-17",
          description: "",
          total_amount: null,
          fund_source: "BANK",
          fund_amount: 500,
        },
      },
      fetchFn: expFetch,
    });
    expect(writtenPayloads[1]).toEqual({
      values: [[2, "2026-12-17", "", "", "BANK", 500, "=H4+G5"]],
    });

    // 3. Ambiguous / missing direction routes to needs_review
    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: null,
        summary: "Money",
        confidence: 0.9,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-12-17", description: "Something", total_amount: null, fund_amount: null },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });

    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: null,
        summary: "Incoming 500",
        confidence: 0.9,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-12-17", total_amount: null, fund_amount: 500, fund_source: null },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });
  });

  it("writes Sales in target month section, Purchase multi-product bill, SALARY, and guards Present Sheet", async () => {
    const salesBatch: unknown[] = [];
    const salesFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("fields=sheets")) {
        return new Response(
          JSON.stringify({
            sheets: [{ properties: { title: "Sales", gridProperties: { rowCount: 20 } }, merges: [] }],
          }),
          { status: 200 },
        );
      }
      if (init?.method === "POST" && url.includes("values:batchUpdate")) {
        salesBatch.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ totalUpdatedRows: 1 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          values: [
            [],
            ["", "", "", "", "JAN"],
            ["SR. No.", "Date", "Customer Name"],
            ["", "", "", "", "", "", "", "", "", "Date", "Amount", "Mode"],
            ["1", "1-Jan-2025", "RAMESH", "SCREW", "BOX", "", "40", "105", "=H5*G5"],
          ],
        }),
        { status: 200 },
      );
    };

    const salesRes = await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_s1",
      extraction: {
        category: "Sales",
        transcript: null,
        summary: "Bablu 40box @100",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2025-01-05",
          party_name: "BABLU",
          items: [{ name: "DRYWALL SCREW 6*25", pricing_basis: "PER_BOX", box_count: 40, rate: 100 }],
          payments: [{ date: "2025-01-05", amount: 4000, mode: "cash" }],
        },
      },
      fetchFn: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (init?.method === "POST" && url.includes(":append")) {
          salesBatch.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ updates: { updatedRows: 1 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ values: [[]] }), { status: 200 });
      },
    });
    expect(salesRes).toEqual({ written: true, sheet: "Sales Ledger", rowNumbers: [2], idempotencyKey: "ops_msg_s1" });
    expect(salesBatch.length).toBe(2);

    // Purchase multi-product bill
    const purchaseBatch: unknown[] = [];
    const purchaseFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("fields=sheets")) {
        return new Response(
          JSON.stringify({
            sheets: [{ properties: { title: "Purchase", gridProperties: { rowCount: 20 } }, merges: [] }],
          }),
          { status: 200 },
        );
      }
      if (init?.method === "POST" && url.includes("values:batchUpdate")) {
        purchaseBatch.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ totalUpdatedRows: 2 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          values: [
            ["SR. No.", "DATE", "Supplier Name"],
            ["", "", "", "", "", "", "", "", "", "", "Date", "Amount", "Mode"],
          ],
        }),
        { status: 200 },
      );
    };

    const purchaseRes = await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_p1",
      extraction: {
        category: "Purchase",
        transcript: null,
        summary: "Fortran Steel 2 items",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2025-09-08",
          party_name: "FORTRAN STEEL",
          items: [
            { name: "WIRE 2.70", qty: 5, rate: 60000 },
            { name: "WIRE 3.20", qty: 2, rate: 52000 },
          ],
          payments: [],
        },
      },
      fetchFn: purchaseFetch,
    });
    expect(purchaseRes).toEqual({ written: true, sheet: "Purchase", rowNumbers: [3, 4], idempotencyKey: "ops_msg_p1" });

    // Present Sheet refuses to overwrite already-populated attendance cell
    const presentFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("fields=sheets")) {
        return new Response(
          JSON.stringify({
            sheets: [{ properties: { title: "Present Sheet", gridProperties: { rowCount: 20 } }, merges: [] }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          values: [
            ["", "", "", "", "", "", "", "", "", "", "JAN"],
            ["SR.N", "NAME OF WORKER", "", "1", "2", "3"],
            ["", "DAY", "", "WED", "THU", "FRI"],
            ["1", "ARJUN", "", "P", "", ""],
          ],
        }),
        { status: 200 },
      );
    };

    const presentRes = await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_att1",
      extraction: {
        category: "Present Sheet",
        transcript: null,
        summary: "Arjun absent on Jan 1",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: { date: "2025-01-01", attendance: [{ staff_name: "ARJUN", status: "A" }] },
      },
      fetchFn: presentFetch,
    });
    expect(presentRes).toEqual({
      written: false,
      needsReviewReason: 'Attendance cell for "ARJUN" on day 1 is already populated.',
    });
  });

  it("reconciles Expense dividers, Sales calculation blocks, SALARY dynamic headers, and Present Sheet", async () => {
    // 1. Merged divider detection (e.g. Expense D1580:F1580)
    const dividers = getMergedDividerRows([
      { startRowIndex: 1579, endRowIndex: 1580, startColumnIndex: 3, endColumnIndex: 6 },
    ]);
    expect(dividers.has(1580)).toBe(true);

    // 2. Sales calculation block detection (rows 555-567)
    const salesFmt = Array.from({ length: 15 }, () => [] as string[]);
    const salesFml = Array.from({ length: 15 }, () => [] as string[]);
    salesFmt[0] = ["SR. No.", "Date", "Customer Name"];
    salesFmt[1] = ["1", "1-Apr-2026", "ABC"];
    salesFmt[5] = ["", "", "TOTAL", "", "", "", "", "", "50000"];
    salesFml[5] = ["", "", "TOTAL", "", "", "", "", "", "=SUM(I2:I5)"];
    expect(
      findCalculationBlockStart({
        formattedRows: salesFmt,
        formulaRows: salesFml,
        startRow: 1,
        endRow: 15,
        srNoCol0Based: 0,
      }),
    ).toBe(6);

    // 3. SALARY dynamic header layout (shifted columns in April 2026)
    const salaryRows = [
      ["", "APRIL 2026"],
      ["Sr", "Employee Name", "Base", "Advance", "Payment Done", "", "Balance"],
      ["", "", "", "", "Date", "Amount", ""],
      ["1", "ALTAMASH", "22000", "2000", "", "", "=C4-D4-F4"],
    ];
    const layout = parseSalaryMonthLayout({ formattedRows: salaryRows, startRow: 1, endRow: 4 });
    expect(layout).toEqual({
      headerRow: 2,
      employeeNameCol: 1,
      paymentDateCol: 4,
      paymentAmountCol: 5,
    });

    let salaryBatch: unknown = null;
    const salaryFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("fields=sheets")) {
        return new Response(
          JSON.stringify({
            sheets: [{ properties: { title: "SALARY", gridProperties: { rowCount: 10 } }, merges: [] }],
          }),
          { status: 200 },
        );
      }
      if (init?.method === "POST" && url.includes("values:batchUpdate")) {
        salaryBatch = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ totalUpdatedCells: 2 }), { status: 200 });
      }
      return new Response(JSON.stringify({ values: salaryRows }), { status: 200 });
    };

    const salRes = await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_sal1",
      extraction: {
        category: "SALARY",
        transcript: null,
        summary: "Altamash paid 20000",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-04-05", party_name: "ALTAMASH", total_amount: 20000 },
      },
      fetchFn: salaryFetch,
    });
    expect(salRes).toEqual({ written: true, sheet: "SALARY", rowNumbers: [4], idempotencyKey: "ops_msg_sal1" });
    expect(salaryBatch).toEqual({
      valueInputOption: "USER_ENTERED",
      data: [
        { range: "'SALARY'!F4", values: [[20000]] },
        { range: "'SALARY'!E4", values: [["2026-04-05"]] },
      ],
    });
  });

  it("calls gemini-3.5-flash-lite endpoint and surfaces HTTP 404 clearly", async () => {
    expect(GEMINI_MODEL).toBe("gemini-3.5-flash-lite");

    let calledUrl = "";
    const okFetch: typeof fetch = async (input) => {
      calledUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      category: "general_chat",
                      transcript: null,
                      summary: "Hello",
                      confidence: 0.99,
                      missing_or_uncertain_fields: [],
                      extracted: {},
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const res = await callGemini25Flash({ apiKey: "k", text: "Hello", fetchFn: okFetch });
    expect(calledUrl).toContain("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect(res.category).toBe("general_chat");

    const notFoundFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: "Model not found" } }), { status: 404 });

    await expect(
      callGemini25Flash({ apiKey: "k", text: "Hello", fetchFn: notFoundFetch, sleepFn: async () => {} }),
    ).rejects.toThrow("Gemini API error (404)");
  });

  it("retries 503 and 429 (with Retry-After), falls back on exhaustion, and fails fast on 401", async () => {
    const sleepCalls: number[] = [];
    const noSleep = async (ms: number) => {
      sleepCalls.push(ms);
    };
    const okPayload = JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  category: "Expense",
                  transcript: null,
                  summary: "Chai nashta 50",
                  confidence: 0.95,
                  missing_or_uncertain_fields: [],
                  extracted: { date: "2026-12-17", description: "Chai nashta", total_amount: 50 },
                }),
              },
            ],
          },
        },
      ],
    });

    // 1. 503 then 429 (Retry-After: 2) then 200 on primary model
    let attempts = 0;
    const retryFetch: typeof fetch = async () => {
      attempts += 1;
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) {
        return new Response("rate limited", { status: 429, headers: { "Retry-After": "2" } });
      }
      return new Response(okPayload, { status: 200 });
    };
    const res1 = await callGemini25Flash({
      apiKey: "k",
      text: "Aaj chai aur nashta ke 50 rupaye kharch hue.",
      fetchFn: retryFetch,
      sleepFn: noSleep,
      baseDelayMs: 10,
    });
    expect(res1.category).toBe("Expense");
    expect(attempts).toBe(3);
    expect(sleepCalls).toContain(2000);

    // 2. Primary exhausts 503 -> falls back to gemini-flash-latest and succeeds
    const modelsCalled: string[] = [];
    const fallbackFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      modelsCalled.push(url);
      if (url.includes("gemini-3.5-flash-lite")) {
        return new Response("unavailable", { status: 503 });
      }
      return new Response(okPayload, { status: 200 });
    };
    const res2 = await callGemini25Flash({
      apiKey: "k",
      text: "Aaj chai aur nashta ke 50 rupaye kharch hue.",
      fetchFn: fallbackFetch,
      sleepFn: noSleep,
      baseDelayMs: 1,
    });
    expect(res2.category).toBe("Expense");
    expect(modelsCalled.filter((u) => u.includes("gemini-3.5-flash-lite"))).toHaveLength(3);
    expect(modelsCalled.some((u) => u.includes("gemini-flash-latest"))).toBe(true);

    // 3. Permanent 401 fails immediately without retries or fallback
    let authCalls = 0;
    const authFailFetch: typeof fetch = async () => {
      authCalls += 1;
      return new Response("unauthorized", { status: 401 });
    };
    await expect(
      callGemini25Flash({ apiKey: "bad", text: "Test", fetchFn: authFailFetch, sleepFn: noSleep }),
    ).rejects.toThrow("Gemini API error (401)");
    expect(authCalls).toBe(1);
  });

  it("validates outgoing Expense without optional payment_mode/fund_source and still guards incoming/missing amount", () => {
    // 1. Hinglish expense with resolved IST date and optional fields listed in missing_or_uncertain_fields
    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: null,
        summary: "Tea and snacks 50",
        confidence: 0.95,
        missing_or_uncertain_fields: ["payment_mode", "fund_source"],
        extracted: {
          date: "2026-12-17",
          description: "Tea and snacks",
          total_amount: 50,
          payment_mode: null,
          fund_source: null,
          fund_amount: null,
        },
      }),
    ).toEqual({ valid: true });

    // 2. English expense with missing optional fields
    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: null,
        summary: "Auto fare 120",
        confidence: 0.92,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-17",
          description: "Auto fare",
          total_amount: 120,
        },
      }),
    ).toEqual({ valid: true });

    // 3. Incoming funds without fund_source must still require review
    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: null,
        summary: "Received 1000",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-17",
          total_amount: null,
          fund_amount: 1000,
          fund_source: null,
        },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });

    // 4. Expense with genuinely missing amount must require review
    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: null,
        summary: "Chai nashta",
        confidence: 0.9,
        missing_or_uncertain_fields: ["total_amount"],
        extracted: {
          date: "2026-12-17",
          description: "Chai nashta",
          total_amount: null,
        },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });
  });

  it("writes Sales to Sales Ledger + Sales Payments, reconciles partial crashes, and preserves UNALLOCATED_CREDIT", async () => {
    const appendedLedgers: unknown[] = [];
    const appendedPayments: unknown[] = [];

    const ledgerFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "POST" && url.includes("Sales%20Ledger") && url.includes(":append")) {
        appendedLedgers.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ updates: { updatedRows: 1 } }), { status: 200 });
      }
      if (init?.method === "POST" && url.includes("Sales%20Payments") && url.includes(":append")) {
        appendedPayments.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ updates: { updatedRows: 2 } }), { status: 200 });
      }
      if (url.includes("Sales%20Ledger")) {
        // Simulate partial crash: #L1 already exists, #L2 is missing
        return new Response(
          JSON.stringify({
            values: [
              ["Sr. No", "Date", "Customer", "Product", "Pkg", "BOX", "KG", "Rate", "Total", "Sale Ref", "Line Ref", "At"],
              [1, "2026-12-17", "TEST CUSTOMER", "ITEM 1", "BOX", 2, "", 100, "=H2*F2", "ops_msg_sl1", "ops_msg_sl1#L1", "2026-12-17T10:00:00Z"],
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("Sales%20Payments")) {
        return new Response(
          JSON.stringify({
            values: [["Payment Sr.", "Date", "Customer", "Sale Ref", "Amount", "Mode", "Payment Ref", "Status"]],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    // Validate PER_KG / PER_BOX
    expect(
      validateExtractionForSheet({
        category: "Sales",
        transcript: null,
        summary: "Ambiguous",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-17",
          party_name: "TEST CUSTOMER",
          items: [{ name: "TEST PRODUCT", qty: 1, rate: 100, pricing_basis: null }],
        },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });

    const { reconcileAndWriteSales } = await import("./sales-ledger");
    const res = await reconcileAndWriteSales({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_sl1",
      extraction: {
        category: "Sales",
        transcript: null,
        summary: "2 items + 2 payments",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-17",
          party_name: "TEST CUSTOMER",
          items: [
            { name: "ITEM 1", pricing_basis: "PER_BOX", box_count: 2, rate: 100 },
            { name: "ITEM 2", pricing_basis: "PER_KG", weight_kg: 10, rate: 140 },
          ],
          payments: [
            { amount: 200, mode: "cash" },
            { amount: 500, mode: "upi", sale_ref: "ON_ACCOUNT" },
          ],
        },
      },
      fetchFn: ledgerFetch,
    });

    expect(res).toEqual({
      written: true,
      sheet: "Sales Ledger",
      rowNumbers: [3],
      idempotencyKey: "ops_msg_sl1",
    });
    // Only #L2 was appended (#L1 was skipped)
    expect((appendedLedgers[0] as { values: unknown[][] }).values).toHaveLength(1);
    expect((appendedLedgers[0] as { values: unknown[][] }).values[0][10]).toBe("ops_msg_sl1#L2");
    // Payments: #P1 ALLOCATED, #P2 UNALLOCATED_CREDIT
    const pmtRows = (appendedPayments[0] as { values: unknown[][] }).values;
    expect(pmtRows).toHaveLength(2);
    expect(pmtRows[0][7]).toBe("ALLOCATED");
    expect(pmtRows[1][3]).toBe("ON_ACCOUNT");
    expect(pmtRows[1][7]).toBe("UNALLOCATED_CREDIT");
  });

  it("handles Hindi, English, Hinglish, negation/correction, multiple transactions, and 2-stage voice transcription", async () => {
    // 1. Negation/correction -> needs_review
    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: null,
        summary: "Correction 500 -> 50",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        is_correction_or_negation: true,
        extracted: { date: "2026-12-17", description: "Chai", total_amount: 50 },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });

    // 2. Multiple transactions in one message -> needs_review
    expect(
      validateExtractionForSheet({
        category: "Expense",
        transcript: null,
        summary: "Expense and Sale",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        has_multiple_transactions: true,
        extracted: { date: "2026-12-17", description: "Chai", total_amount: 50 },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });

    // 3. Unclear voice transcript spans -> needs_review even if extraction confidence is high
    expect(
      validateExtractionForSheet(
        {
          category: "Expense",
          transcript: "Aaj chai ke [unclear] rupaye kharch hue",
          summary: "Tea",
          confidence: 0.95,
          missing_or_uncertain_fields: [],
          extracted: { date: "2026-12-17", description: "Chai", total_amount: 50 },
        },
        { uncertainSpans: ["amount unclear due to machine noise"] },
      ),
    ).toMatchObject({ valid: false, status: "needs_review" });

    // 4. Stage 1 voice transcription (Hindi/English/Hinglish code-switching)
    const audioBytes = new Uint8Array([82, 73, 70, 70]).buffer;
    const tMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      transcript: "Ramesh ko 2 box drywall screws diye, payment kal milega",
                      language: "hinglish",
                      confidence: 0.94,
                      uncertain_segments: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );

    const tRes = await transcribeVoiceAudio({
      apiKey: "k",
      mediaBytes: audioBytes,
      mediaMime: "audio/wav",
      fetchFn: tMock,
    });
    expect(tRes.language).toBe("hinglish");
    expect(tRes.transcript).toContain("drywall screws");
    expect(tRes.uncertain_segments).toEqual([]);

    // 5. Lock snapshot preserves saved ai_transcript and transcript_status so extraction retries don't re-transcribe
    const lockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(":commit")) {
        return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          updateTime: "2026-12-17T10:00:00Z",
          fields: {
            ai_status: { stringValue: "failed" },
            message_type: { stringValue: "voice" },
            attachment_key: { stringValue: "ops-media/u1/voice.wav" },
            transcript_status: { stringValue: "completed" },
            ai_transcript: { stringValue: "आज चाय के 50 रुपये खर्च हुए।" },
            transcript_uncertain_spans: { arrayValue: { values: [] } },
          },
        }),
        { status: 200 },
      );
    };

    const lock = await acquireAiProcessingLock({
      projectId: "p1",
      accessToken: "t",
      messageId: "v1",
      fetchFn: lockFetch,
    });
    expect(lock.acquired).toBe(true);
    if (lock.acquired) {
      expect(lock.message.transcriptStatus).toBe("completed");
      expect(lock.message.aiTranscript).toBe("आज चाय के 50 रुपये खर्च हुए।");
      expect(lock.message.attachmentKey).toBe("ops-media/u1/voice.wav");
    }
  });

  it("handles PAYMENT_RECEIVED (English/Hinglish/Hindi), missing customer -> needs_review, and idempotent Sales Payments write", async () => {
    // 1. Missing customer identity routes to needs_review ("Received 500, remaining amount is pending.")
    expect(
      validateExtractionForSheet({
        category: "PAYMENT_RECEIVED",
        transcript: null,
        summary: "Received 500 cash, remaining pending",
        confidence: 0.95,
        missing_or_uncertain_fields: ["sale_reference", "remaining_balance"],
        extracted: {
          date: "2026-12-17",
          party_name: null,
          amount_received: 500,
          payment_mode: "cash",
          sale_reference: null,
          remaining_balance: null,
        },
      }),
    ).toMatchObject({ valid: false, status: "needs_review" });

    // 2. Known customer ("Received ₹500 from Ramesh in cash." / "Ramesh ne 500 rupaye cash diye." / "Ramesh se paanch sau rupaye mile.")
    const validPayment = {
      category: "PAYMENT_RECEIVED" as const,
      transcript: "Ramesh se paanch sau rupaye mile.",
      summary: "Received ₹500 from Ramesh in cash",
      confidence: 0.96,
      missing_or_uncertain_fields: ["sale_reference"],
      extracted: {
        date: "2026-12-17",
        party_name: "RAMESH",
        amount_received: 500,
        payment_mode: "cash",
        sale_reference: null,
        remaining_balance: null,
      },
    };
    expect(validateExtractionForSheet(validPayment)).toEqual({ valid: true });

    // 3. Writes to Sales Payments as ON_ACCOUNT / UNALLOCATED_CREDIT, and skips duplicate on retry
    const appended: unknown[] = [];
    let alreadyInSheet = false;
    const pmtFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "POST" && url.includes("Sales%20Payments") && url.includes(":append")) {
        appended.push(JSON.parse(String(init.body)));
        alreadyInSheet = true;
        return new Response(JSON.stringify({ updates: { updatedRows: 1 } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          values: alreadyInSheet
            ? [
                ["Payment Sr.", "Payment Date", "Customer Name", "Sale Ref", "Amount Paid", "Mode", "Payment Ref", "Allocation Status"],
                [1, "2026-12-17", "RAMESH", "ON_ACCOUNT", 500, "CASH", "ops_msg_pmt1#P1", "UNALLOCATED_CREDIT"],
              ]
            : [["Payment Sr.", "Payment Date", "Customer Name", "Sale Ref", "Amount Paid", "Mode", "Payment Ref", "Allocation Status"]],
        }),
        { status: 200 },
      );
    };

    const { reconcileAndWriteCustomerPayment } = await import("./sales-ledger");
    const firstWrite = await reconcileAndWriteCustomerPayment({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_pmt1",
      extraction: validPayment,
      fetchFn: pmtFetch,
    });
    expect(firstWrite).toEqual({
      written: true,
      sheet: "Sales Payments",
      rowNumbers: [2],
      idempotencyKey: "ops_msg_pmt1",
    });
    expect((appended[0] as { values: unknown[][] }).values[0]).toEqual([
      1,
      "2026-12-17",
      "RAMESH",
      "ON_ACCOUNT",
      500,
      "CASH",
      "ops_msg_pmt1#P1",
      "UNALLOCATED_CREDIT",
    ]);

    // Retry with same idempotencyKey does NOT append a duplicate
    const retryWrite = await reconcileAndWriteCustomerPayment({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_pmt1",
      extraction: validPayment,
      fetchFn: pmtFetch,
    });
    expect(retryWrite.rowNumbers).toEqual([2]);
    expect(appended).toHaveLength(1);
  });

  it("enforces year-qualified SALARY month matching (never writes 2026 into DEC 2025)", async () => {
    const salary2025Only = [
      ["", "DEC 2025"],
      ["Sr", "Employee Name", "Salary", "Payment Done", "", "Balance"],
      ["", "", "", "Date", "Amount", ""],
      ["1", "RAMESH", "18000", "", "", "18000"],
    ];

    const makeSalaryFetch = (rows: string[][]): typeof fetch => {
      return async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("fields=sheets")) {
          return new Response(
            JSON.stringify({
              sheets: [{ properties: { title: "SALARY", gridProperties: { rowCount: 20 } }, merges: [] }],
            }),
            { status: 200 },
          );
        }
        if (init?.method === "POST" && url.includes("values:batchUpdate")) {
          return new Response(JSON.stringify({ totalUpdatedCells: 2 }), { status: 200 });
        }
        return new Response(JSON.stringify({ values: rows }), { status: 200 });
      };
    };

    // 1. 2026-12-17 must NEVER select DEC 2025 -> fails closed
    const res2025 = await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_sal_2026",
      extraction: {
        category: "SALARY",
        transcript: "Aaj Ramesh ki salary di 18000 salary",
        summary: "Ramesh salary 18000",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-12-17", party_name: "RAMESH", total_amount: 18000 },
      },
      fetchFn: makeSalaryFetch(salary2025Only),
    });
    expect(res2025).toEqual({
      written: false,
      needsReviewReason: "Year-qualified month section for 2026-12-17 not found in SALARY.",
    });

    // 2. Selects DEC 2026 when explicitly present alongside DEC 2025
    const salaryBothYears = [
      ...salary2025Only,
      ["", "DEC 2026"],
      ["Sr", "Employee Name", "Salary", "Payment Done", "", "Balance"],
      ["", "", "", "Date", "Amount", ""],
      ["1", "RAMESH", "18000", "", "", "18000"],
    ];
    const res2026 = await writeTransactionToSheet({
      accessToken: "t",
      spreadsheetId: "s1",
      idempotencyKey: "ops_msg_sal_2026_ok",
      extraction: {
        category: "SALARY",
        transcript: "Aaj Ramesh ki salary di 18000 salary",
        summary: "Ramesh salary 18000",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: { date: "2026-12-17", party_name: "RAMESH", total_amount: 18000 },
      },
      fetchFn: makeSalaryFetch(salaryBothYears),
    });
    expect(res2026).toEqual({
      written: true,
      sheet: "SALARY",
      rowNumbers: [8],
      idempotencyKey: "ops_msg_sal_2026_ok",
    });

    // 3. Multiple matching DEC 2026 sections -> fails closed
    expect(
      findMonthSectionBounds({
        rows: [["", "DEC 2026"], ["1", "RAMESH"], ["", "DEC 2026"], ["1", "RAMESH"]],
        monthTokens: ["DEC"],
        targetYear: 2026,
        requireYearMatch: true,
      }),
    ).toBeNull();
  });

  it("enforces private conversation media ownership and 24-hour staff expiry in Worker", () => {
    const nowMs = Date.UTC(2026, 11, 19, 10, 0, 0);
    const freshMs = nowMs - 60 * 60 * 1000;
    const expiredMs = nowMs - TWENTY_FOUR_HOURS_MS - 1000;

    // Staff A can access own fresh media
    expect(
      authorizeMediaAccess({
        role: "staff",
        uid: "staffA",
        requestedKey: "ops-media/staffA/img.png",
        message: { attachmentKey: "ops-media/staffA/img.png", conversationStaffId: "staffA", createdAtMs: freshMs },
        nowMs,
      }),
    ).toEqual({ allowed: true });

    // Staff A CANNOT access Staff B's media
    expect(
      authorizeMediaAccess({
        role: "staff",
        uid: "staffA",
        requestedKey: "ops-media/staffB/img.png",
        message: { attachmentKey: "ops-media/staffB/img.png", conversationStaffId: "staffB", createdAtMs: freshMs },
        nowMs,
      }),
    ).toMatchObject({ allowed: false, status: 403 });

    // Staff A CANNOT access own media after 24 hours
    expect(
      authorizeMediaAccess({
        role: "staff",
        uid: "staffA",
        requestedKey: "ops-media/staffA/img.png",
        message: { attachmentKey: "ops-media/staffA/img.png", conversationStaffId: "staffA", createdAtMs: expiredMs },
        nowMs,
      }),
    ).toMatchObject({ allowed: false, status: 403 });

    // Owner CAN access expired media from any staff member permanently
    expect(
      authorizeMediaAccess({
        role: "owner",
        uid: "owner1",
        requestedKey: "ops-media/staffA/img.png",
        message: { attachmentKey: "ops-media/staffA/img.png", conversationStaffId: "staffA", createdAtMs: expiredMs },
        nowMs,
      }),
    ).toEqual({ allowed: true });

    // Mismatched attachment_key returns 403
    expect(
      authorizeMediaAccess({
        role: "owner",
        uid: "owner1",
        requestedKey: "ops-media/staffB/other.png",
        message: { attachmentKey: "ops-media/staffA/img.png", conversationStaffId: "staffA", createdAtMs: freshMs },
        nowMs,
      }),
    ).toMatchObject({ allowed: false, status: 403 });
  });

  it("captures senderRole and recipientId in processing lock so owner replies are ignored before AI", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(":commit")) {
        return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          updateTime: "2026-12-19T10:00:00Z",
          fields: {
            ai_status: { stringValue: "idle" },
            sender_role: { stringValue: "owner" },
            recipient_id: { stringValue: "staffA" },
            body: { stringValue: "Okay received, will check 500" },
          },
        }),
        { status: 200 },
      );
    };

    const lock = await acquireAiProcessingLock({
      projectId: "p1",
      accessToken: "t1",
      messageId: "owner-reply-1",
      fetchFn: mockFetch,
    });
    expect(lock.acquired).toBe(true);
    if (lock.acquired) {
      expect(lock.message.senderRole).toBe("owner");
      expect(lock.message.recipientId).toBe("staffA");
    }
  });

  it("endpoint POST /ai/process ignores owner replies with zero Gemini, Sheets, or ledger writes", async () => {
    const workerModule = await import("./index");
    const worker = workerModule.default;

    // Generate temporary RS256 keypair for both Firebase ID token and Service Account mocks
    const keyPair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const pubJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey & { kid?: string };
    pubJwk.kid = "test-kid";
    const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(pkcs8)))}\n-----END PRIVATE KEY-----`;

    const b64u = (str: string) =>
      btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const nowSec = Math.floor(Date.now() / 1000);
    const header = b64u(JSON.stringify({ alg: "RS256", kid: "test-kid" }));
    const payload = b64u(
      JSON.stringify({
        aud: "innova-ops-614b7",
        iss: "https://securetoken.google.com/innova-ops-614b7",
        sub: "owner-1",
        exp: nowSec + 3600,
      }),
    );
    const sig = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keyPair.privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    const sigB64u = btoa(String.fromCharCode(...new Uint8Array(sig)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    const fakeIdToken = `${header}.${payload}.${sigB64u}`;

    const env = {
      FIREBASE_PROJECT_ID: "innova-ops-614b7",
      SUPABASE_BUCKET: "ops-chat-media",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-sr-key",
      GEMINI_API_KEY: "test-gemini-key",
      GOOGLE_SPREADSHEET_ID: "test-sheet-id",
      GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: "sa@innova-ops-614b7.iam.gserviceaccount.com",
        private_key: pem,
      }),
    };

    const runScenario = async (isOwnerReply: boolean) => {
      const counts = { gemini: 0, sheets: 0, ledgerWrite: 0 };
      const origFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("service_accounts/v1/jwk")) {
          return new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200 });
        }
        if (url.includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "google-tok", expires_in: 3600 }), { status: 200 });
        }
        if (url.includes("/staff_profiles/")) {
          return new Response(
            JSON.stringify({
              fields: {
                is_active: { booleanValue: true },
                approval_status: { stringValue: "approved" },
                role: { stringValue: "owner" },
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/ai_ledger/")) {
          if (init?.method === "PATCH") counts.ledgerWrite += 1;
          return new Response("", { status: 404 });
        }
        if (url.includes(":commit")) {
          return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
        }
        if (url.includes("/ops_messages/") && (!init?.method || init.method === "GET")) {
          return new Response(
            JSON.stringify({
              updateTime: "2026-12-19T10:00:00Z",
              fields: {
                ai_status: { stringValue: "idle" },
                sender_role: { stringValue: isOwnerReply ? "owner" : "staff" },
                ...(isOwnerReply ? { recipient_id: { stringValue: "staffA" } } : {}),
                body: { stringValue: isOwnerReply ? "Okay, paid 500" : "Good morning" },
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/ops_messages/") && init?.method === "PATCH") {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        if (url.includes("generativelanguage.googleapis.com")) {
          counts.gemini += 1;
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          category: "general_chat",
                          transcript: null,
                          summary: "Greeting",
                          confidence: 0.99,
                          missing_or_uncertain_fields: [],
                          extracted: {},
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("sheets.googleapis.com")) {
          counts.sheets += 1;
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return new Response("unexpected: " + url, { status: 500 });
      };

      try {
        const req = new Request("https://worker.test/ai/process", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fakeIdToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ messageId: isOwnerReply ? "owner-reply-1" : "staff-msg-1" }),
        });
        const res = await worker.fetch(req, env);
        const body = (await res.json()) as { status?: string; reason?: string };
        return { httpStatus: res.status, body, counts };
      } finally {
        globalThis.fetch = origFetch;
      }
    };

    const ownerResult = await runScenario(true);
    expect(ownerResult.httpStatus).toBe(200);
    expect(ownerResult.body.status).toBe("ignored");
    expect(ownerResult.body.reason).toBe("owner_reply");
    expect(ownerResult.counts).toEqual({ gemini: 0, sheets: 0, ledgerWrite: 0 });

    const staffResult = await runScenario(false);
    expect(staffResult.httpStatus).toBe(200);
    expect(staffResult.body.status).toBe("ignored");
    expect(staffResult.counts.gemini).toBe(1);
    expect(staffResult.counts.sheets).toBe(0);
    expect(staffResult.counts.ledgerWrite).toBe(0);
  });

  it("normalizes Indian phone numbers and atomically registers pending staff with duplicate 409 guard", async () => {
    const { normalizeIndianPhone, registerPendingStaffAtomically } = await import("./staff-register");

    expect(normalizeIndianPhone("9876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("+91 98765 43210")).toBe("+919876543210");
    expect(normalizeIndianPhone("919876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("09876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("1234567890")).toBeNull();
    expect(normalizeIndianPhone("+14155552671")).toBeNull();
    expect(normalizeIndianPhone("abc")).toBeNull();

    // Invalid phone rejected before commit
    let fetchCalled = false;
    const badRes = await registerPendingStaffAtomically({
      projectId: "innova-ops-614b7",
      accessToken: "tok",
      uid: "anon-1",
      fullName: "Ramesh",
      phoneNumber: "12345",
      fetchFn: async () => {
        fetchCalled = true;
        return new Response("{}", { status: 200 });
      },
    });
    expect(badRes).toMatchObject({ ok: false, status: 400 });
    expect(fetchCalled).toBe(false);

    // Valid signup sends atomic commit for both phone_registry and staff_profiles
    type CommitBody = {
      writes: Array<{
        currentDocument: { exists: boolean };
        update: { name: string; fields: Record<string, unknown> };
      }>;
    };
    const captured: { body: CommitBody | null } = { body: null };
    const okRes = await registerPendingStaffAtomically({
      projectId: "innova-ops-614b7",
      accessToken: "tok",
      uid: "anon-1",
      fullName: "Ramesh Kumar",
      phoneNumber: "9876543210",
      nowIso: "2026-12-19T10:00:00.000Z",
      fetchFn: async (_url, init) => {
        captured.body = JSON.parse(String(init?.body)) as CommitBody;
        return new Response(JSON.stringify({ writeResults: [{}, {}] }), { status: 200 });
      },
    });
    expect(okRes).toEqual({ ok: true, phone: "+919876543210", uid: "anon-1" });
    expect(captured.body?.writes).toHaveLength(2);
    expect(captured.body?.writes[0].currentDocument).toEqual({ exists: false });
    expect(captured.body?.writes[0].update.name).toContain("/phone_registry/919876543210");
    expect(captured.body?.writes[1].currentDocument).toEqual({ exists: false });
    expect(captured.body?.writes[1].update.name).toContain("/staff_profiles/anon-1");
    expect(captured.body?.writes[1].update.fields.role).toEqual({ stringValue: "staff" });
    expect(captured.body?.writes[1].update.fields.is_active).toEqual({ booleanValue: false });
    expect(captured.body?.writes[1].update.fields.approval_status).toEqual({ stringValue: "pending" });

    // Duplicate/concurrent registration returns 409
    const dupRes = await registerPendingStaffAtomically({
      projectId: "innova-ops-614b7",
      accessToken: "tok",
      uid: "anon-2",
      fullName: "Suresh",
      phoneNumber: "+91 9876543210",
      fetchFn: async () => new Response(JSON.stringify({ error: { status: "ALREADY_EXISTS" } }), { status: 409 }),
    });
    expect(dupRes).toMatchObject({ ok: false, status: 409 });
  });

  it("rate limits registration attempts and atomically deactivates old UID while releasing phone_registry", async () => {
    const {
      checkRegisterRateLimit,
      releaseStaffPhoneAtomically,
      resetRegisterRateLimitsForTest,
    } = await import("./staff-register");

    resetRegisterRateLimitsForTest();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 5; i++) {
      expect(checkRegisterRateLimit("ip:1.2.3.4", t0 + i * 1000).allowed).toBe(true);
    }
    const blocked = checkRegisterRateLimit("ip:1.2.3.4", t0 + 6000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    // Different IP is still allowed
    expect(checkRegisterRateLimit("ip:5.6.7.8", t0 + 6000).allowed).toBe(true);

    // 1. Correct UID + matching phone -> verifies registry GET then commits with updateTime precondition
    type ReleaseBody = {
      writes: Array<{
        currentDocument?: { updateTime?: string };
        updateMask?: { fieldPaths: string[] };
        update?: { name: string; fields: Record<string, unknown> };
        delete?: string;
      }>;
    };
    const captured: { body: ReleaseBody | null; commits: number } = { body: null, commits: 0 };
    const rel = await releaseStaffPhoneAtomically({
      projectId: "innova-ops-614b7",
      accessToken: "tok",
      staffUid: "old-uid-1",
      phoneNumber: "+91 98765 43210",
      nowIso: "2026-12-19T11:00:00.000Z",
      fetchFn: async (_url, init) => {
        if (init?.method === "GET") {
          return new Response(
            JSON.stringify({
              fields: { uid: { stringValue: "old-uid-1" } },
              updateTime: "2026-12-19T10:00:00.123456Z",
            }),
            { status: 200 },
          );
        }
        captured.commits += 1;
        captured.body = JSON.parse(String(init?.body)) as ReleaseBody;
        return new Response(JSON.stringify({ writeResults: [{}, {}] }), { status: 200 });
      },
    });
    expect(rel).toEqual({ ok: true, staffUid: "old-uid-1", phone: "+919876543210" });
    expect(captured.commits).toBe(1);
    expect(captured.body?.writes).toHaveLength(2);
    expect(captured.body?.writes[0].update?.name).toContain("/staff_profiles/old-uid-1");
    expect(captured.body?.writes[0].updateMask?.fieldPaths).toEqual([
      "is_active",
      "approval_status",
      "phone_released_at",
    ]);
    expect(captured.body?.writes[0].update?.fields.is_active).toEqual({ booleanValue: false });
    expect(captured.body?.writes[0].update?.fields.approval_status).toEqual({ stringValue: "released" });
    expect(captured.body?.writes[1].delete).toContain("/phone_registry/919876543210");
    expect(captured.body?.writes[1].currentDocument).toEqual({
      updateTime: "2026-12-19T10:00:00.123456Z",
    });

    // 2. UID A + phone belonging to UID B -> rejected (409), ZERO commits
    let mismatchCommits = 0;
    const mismatchRes = await releaseStaffPhoneAtomically({
      projectId: "innova-ops-614b7",
      accessToken: "tok",
      staffUid: "uid-A",
      phoneNumber: "+919876543210",
      fetchFn: async (_url, init) => {
        if (init?.method === "GET") {
          return new Response(
            JSON.stringify({
              fields: { uid: { stringValue: "uid-B" } },
              updateTime: "2026-12-19T10:00:00.000Z",
            }),
            { status: 200 },
          );
        }
        mismatchCommits += 1;
        return new Response("{}", { status: 200 });
      },
    });
    expect(mismatchRes).toMatchObject({ ok: false, status: 409 });
    expect(mismatchCommits).toBe(0);

    // 3. Missing phone registry -> rejected (404), ZERO commits
    let missingCommits = 0;
    const missingRes = await releaseStaffPhoneAtomically({
      projectId: "innova-ops-614b7",
      accessToken: "tok",
      staffUid: "uid-A",
      phoneNumber: "+919876543210",
      fetchFn: async (_url, init) => {
        if (init?.method === "GET") return new Response("not found", { status: 404 });
        missingCommits += 1;
        return new Response("{}", { status: 200 });
      },
    });
    expect(missingRes).toMatchObject({ ok: false, status: 404 });
    expect(missingCommits).toBe(0);

    // 4. Registry updateTime changed between GET and commit -> atomic conflict (409), no retry
    let conflictCommits = 0;
    const conflictRes = await releaseStaffPhoneAtomically({
      projectId: "innova-ops-614b7",
      accessToken: "tok",
      staffUid: "old-uid-1",
      phoneNumber: "+919876543210",
      fetchFn: async (_url, init) => {
        if (init?.method === "GET") {
          return new Response(
            JSON.stringify({
              fields: { uid: { stringValue: "old-uid-1" } },
              updateTime: "2026-12-19T10:00:00.000Z",
            }),
            { status: 200 },
          );
        }
        conflictCommits += 1;
        return new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION" } }), { status: 400 });
      },
    });
    expect(conflictRes).toMatchObject({ ok: false, status: 409 });
    expect(conflictCommits).toBe(1);

    // 5. Two concurrent release attempts -> only one succeeds
    let concurrentCommitCount = 0;
    const sharedFetch: typeof fetch = async (_url, init) => {
      if (init?.method === "GET") {
        return new Response(
          JSON.stringify({
            fields: { uid: { stringValue: "old-uid-1" } },
            updateTime: "2026-12-19T10:00:00.000Z",
          }),
          { status: 200 },
        );
      }
      concurrentCommitCount += 1;
      if (concurrentCommitCount === 1) {
        return new Response(JSON.stringify({ writeResults: [{}, {}] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION" } }), { status: 409 });
    };
    const [r1, r2] = await Promise.all([
      releaseStaffPhoneAtomically({ projectId: "p", accessToken: "t", staffUid: "old-uid-1", phoneNumber: "+919876543210", fetchFn: sharedFetch }),
      releaseStaffPhoneAtomically({ projectId: "p", accessToken: "t", staffUid: "old-uid-1", phoneNumber: "+919876543210", fetchFn: sharedFetch }),
    ]);
    expect([r1.ok, r2.ok].filter(Boolean)).toHaveLength(1);
    expect([r1.ok, r2.ok].filter((v) => !v)).toHaveLength(1);
  });

  it("rejects POST /staff/register when CF-Connecting-IP is missing even with forged X-Forwarded-For", async () => {
    const worker = (await import("./index")).default;
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" });
    const b64u = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const nowSec = Math.floor(Date.now() / 1000);
    const unsigned = `${b64u({ alg: "RS256", kid: "test-kid" })}.${b64u({
      iss: "https://securetoken.google.com/innova-ops-614b7",
      aud: "innova-ops-614b7",
      sub: "anon-ip-test",
      exp: nowSec + 3600,
      firebase: { sign_in_provider: "anonymous" },
    })}`;
    const fakeIdToken = `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("jwk")) {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid: "test-kid", alg: "RS256", use: "sig" }] }), { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    };
    try {
      const req = new Request("https://worker.test/staff/register", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fakeIdToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "203.0.113.99",
        },
        body: JSON.stringify({ fullName: "Test Staff", phoneNumber: "9876543210" }),
      });
      const res = await worker.fetch(req, {
        FIREBASE_PROJECT_ID: "innova-ops-614b7",
        SUPABASE_BUCKET: "ops-chat-media",
        SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "test",
      });
      expect(res.status).toBe(400);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
