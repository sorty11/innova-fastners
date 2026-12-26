import { describe, expect, it } from "vitest";
import type { AiExtractionResult } from "./ai";
import { validateExtractionForSheet } from "./validation";
import {
  findAndResolvePendingToolingContext,
  formatIstDisplayTimestamp,
  isValidCalendarDate,
  mergePendingToolingClarification,
  normalizeToolingAction,
  normalizeToolingMachine,
  normalizeToolingTool,
  reconcileAndWriteTooling,
} from "./tooling";

function buildMockMatrixRows(existingCells?: Record<string, string>): string[][] {
  const rows: string[][] = Array.from({ length: 36 }, () => Array(14).fill(""));
  // Row 2 (index 1): exact tool headers B2:N2
  const headers = [
    "",
    "TOOL",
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
  ];
  rows[1] = headers;
  rows[2][0] = "MACHINE";
  const machines: Array<[number, string]> = [
    [5, "HEADER 1"],
    [7, "HEADER 2"],
    [9, "HEADER 3"],
    [11, "HEADER 4"],
    [13, "HEADER 5"],
    [15, "HEADER 6"],
    [17, "HEADER 7"],
    [19, "HEADER 1 SDS"],
    [21, "ROLLING 1"],
    [23, "ROLLING 2"],
    [25, "ROLLING 3"],
    [27, "ROLLING 4"],
    [29, "ROLLING 5"],
    [31, "ROLLING 6"],
    [33, "ROLLING 1 SDS"],
    [35, "POINTING MACHINE"],
  ];
  for (const [r, name] of machines) {
    rows[r - 1][0] = name;
  }
  if (existingCells) {
    for (const [cell, val] of Object.entries(existingCells)) {
      const m = cell.match(/^([A-Z]+)(\d+)$/);
      if (m) {
        const colIdx = m[1].charCodeAt(0) - 65;
        const rowIdx = Number(m[2]) - 1;
        rows[rowIdx][colIdx] = val;
      }
    }
  }
  return rows;
}

describe("Innova Ops TOOLING Matrix Integration", () => {
  it("normalizes exact machine names and tool categories with safe aliases", () => {
    expect(normalizeToolingMachine("Header 1")).toBe("HEADER 1");
    expect(normalizeToolingMachine("rolling 3")).toBe("ROLLING 3");
    expect(normalizeToolingMachine("Header 1 SDS")).toBe("HEADER 1 SDS");
    expect(normalizeToolingMachine("Pointing")).toBe("POINTING MACHINE");
    expect(normalizeToolingMachine("Unknown Machine 9")).toBeNull();

    expect(normalizeToolingTool("2nd punch")).toBe("2ND PUNCH");
    expect(normalizeToolingTool("Second Punch")).toBe("2ND PUNCH");
    expect(normalizeToolingTool("die")).toBe("DIE");
    // Generic ambiguous names must NOT be guessed
    expect(normalizeToolingTool("punch")).toBeNull();
    expect(normalizeToolingTool("casing")).toBeNull();
  });

  it("formats IST timestamps cleanly with zero transaction ID leakage", () => {
    expect(formatIstDisplayTimestamp("2026-12-25T11:59:00.000Z")).toBe("25 Dec 2026 · 5:29 PM");
    expect(formatIstDisplayTimestamp("2026-12-25T05:30:00.000Z")).toBe("25 Dec 2026 · 11:00 AM");
  });

  it("writes Header 1 / 2ND PUNCH to C5 and Rolling 3 / DIE to H25 with clean IST text", async () => {
    let batchBody: { data: Array<{ range: string; values: string[][] }> } | null = null;
    const mockFetch: typeof fetch = async (url, init) => {
      if (init?.method === "POST" && String(url).includes(":batchUpdate")) {
        batchBody = JSON.parse(String(init.body));
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(JSON.stringify({ values: buildMockMatrixRows() }), { status: 200 });
    };

    const ext: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Header 1 ka 2nd punch change hua aur Rolling 3 ki die change ki",
      summary: "HEADER 1 2ND PUNCH + ROLLING 3 DIE",
      confidence: 0.95,
      missing_or_uncertain_fields: [],
      extracted: {
        date: "2026-12-25",
        tooling_events: [
          { machine: "Header 1", tool: "2nd punch" },
          { machine: "Rolling 3", tool: "die" },
        ],
      },
    };
    expect(validateExtractionForSheet(ext)).toEqual({ valid: true });

    const res = await reconcileAndWriteTooling({
      accessToken: "tok",
      spreadsheetId: "dup-sheet",
      idempotencyKey: "ops_msg_tm1",
      nowIso: "2026-12-25T11:59:00.000Z", // 5:29 PM IST
      extraction: ext,
      fetchFn: mockFetch,
    });
    expect(res).toMatchObject({
      written: true,
      sheet: "TOOLING",
      updatedCells: ["C5", "H25"],
    });
    expect(batchBody!.data).toEqual([
      { range: "'TOOLING'!C5", values: [["25 Dec 2026 · 5:29 PM"]] },
      { range: "'TOOLING'!H25", values: [["25 Dec 2026 · 5:29 PM"]] },
    ]);
    // Ensure no internal transaction ID ever leaks into visible sheet cells
    expect(JSON.stringify(batchBody!.data)).not.toContain("ops_msg_");
  });

  it("preserves prior history and appends separate same-day replacements on new lines", async () => {
    const captured: Array<{ range: string; values: string[][] }> = [];
    const mockFetch: typeof fetch = async (url, init) => {
      if (init?.method === "POST" && String(url).includes(":batchUpdate")) {
        const body = JSON.parse(String(init.body)) as { data: Array<{ range: string; values: string[][] }> };
        captured.push(...body.data);
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          values: buildMockMatrixRows({
            C5: "25 Dec 2026 · 5:29 PM",
          }),
        }),
        { status: 200 },
      );
    };

    const res = await reconcileAndWriteTooling({
      accessToken: "tok",
      spreadsheetId: "dup-sheet",
      idempotencyKey: "ops_msg_second",
      nowIso: "2026-12-25T12:45:00.000Z", // 6:15 PM IST
      extraction: {
        category: "TOOLING",
        transcript: "Header 1 ka 2nd punch change hua",
        summary: "Same-day second replacement",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-25",
          tooling_events: [{ machine: "HEADER 1", tool: "2ND PUNCH" }],
        },
      },
      fetchFn: mockFetch,
    });
    expect(res).toMatchObject({ written: true, updatedCells: ["C5"] });
    expect(captured).toEqual([
      {
        range: "'TOOLING'!C5",
        values: [["25 Dec 2026 · 5:29 PM\n25 Dec 2026 · 6:15 PM"]],
      },
    ]);
  });

  it("routes ambiguous tool or unknown machine to needs_review without guessing", () => {
    const ambiguousTool: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Header 1 ka punch change hua",
      summary: "Ambiguous punch",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: {
        date: "2026-12-24",
        tooling_events: [{ machine: "Header 1", tool: "punch" }],
      },
    };
    expect(validateExtractionForSheet(ambiguousTool)).toMatchObject({
      valid: false,
      status: "needs_review",
    });

    const unknownMachine: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Machine 99 ki die change ki",
      summary: "Unknown machine",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: {
        date: "2026-12-24",
        tooling_events: [{ machine: "Machine 99", tool: "die" }],
      },
    };
    expect(validateExtractionForSheet(unknownMachine)).toMatchObject({
      valid: false,
      status: "needs_review",
    });
  });

  it("supports all Tooling Change Register V1 actions without misrepresenting non-replacements in the matrix", async () => {
    expect(normalizeToolingAction("replaced")).toBe("REPLACED");
    expect(normalizeToolingAction("changed")).toBe("CHANGED");
    expect(normalizeToolingAction("repaired")).toBe("REPAIRED");
    expect(normalizeToolingAction("adjusted")).toBe("ADJUSTED");
    expect(normalizeToolingAction("removed")).toBe("REMOVED");
    expect(normalizeToolingAction("installed")).toBe("INSTALLED");
    expect(normalizeToolingAction("unknown_action")).toBeNull();

    let batchCalls = 0;
    const mockFetch: typeof fetch = async (url, init) => {
      if (init?.method === "POST" && String(url).includes(":batchUpdate")) {
        batchCalls += 1;
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(JSON.stringify({ values: buildMockMatrixRows() }), { status: 200 });
    };

    const res = await reconcileAndWriteTooling({
      accessToken: "tok",
      spreadsheetId: "dup-sheet",
      idempotencyKey: "ops_msg_repair",
      nowIso: "2026-12-25T12:20:00.000Z",
      extraction: {
        category: "TOOLING",
        transcript: "Rolling 3 ka die repair hua aur Header 2 ka first punch adjust kiya",
        summary: "Repair + Adjust",
        confidence: 0.95,
        missing_or_uncertain_fields: [],
        extracted: {
          date: "2026-12-25",
          tooling_events: [
            { machine: "ROLLING 3", tool: "DIE", action: "REPAIRED" },
            { machine: "HEADER 2", tool: "FIRST PUNCH", action: "ADJUSTED" },
          ],
        },
      },
      fetchFn: mockFetch,
    });
    expect(res).toMatchObject({ written: true, sheet: "TOOLING", updatedCells: [] });
    expect(batchCalls).toBe(0);
  });

  it("returns specific clarification questions before generic confidence errors for incomplete voice transcripts", () => {
    // 1. "Aaj ka first punch change hua" (low confidence + missing machine)
    const missingMachine: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Aaj ka first punch change hua",
      summary: "First punch changed",
      confidence: 0.45,
      missing_or_uncertain_fields: ["machine"],
      extracted: {
        date: "2026-12-25",
        tooling_events: [{ machine: null, tool: "FIRST PUNCH", action: "REPLACED" }],
      },
    };
    expect(validateExtractionForSheet(missingMachine)).toEqual({
      valid: false,
      status: "needs_review",
      reason: "Which machine was this tool changed on?",
    });

    // 2. "Punch change hua hai" (missing machine + ambiguous punch)
    const bothMissing: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Punch change hua hai",
      summary: "Punch changed",
      confidence: 0.35,
      missing_or_uncertain_fields: ["machine", "tool"],
      extracted: {
        date: "2026-12-25",
        tooling_events: [{ machine: null, tool: "punch", action: "REPLACED" }],
      },
    };
    expect(validateExtractionForSheet(bothMissing)).toEqual({
      valid: false,
      status: "needs_review",
      reason: "Which machine was this tool changed on? And which punch category — First Punch or Second Punch?",
    });

    // 3. "Header 1 ka punch change hua" (machine known, punch ambiguous)
    const punchOnly: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Header 1 ka punch change hua",
      summary: "Header 1 punch changed",
      confidence: 0.5,
      missing_or_uncertain_fields: ["tool"],
      extracted: {
        date: "2026-12-25",
        tooling_events: [{ machine: "HEADER 1", tool: "punch", action: "REPLACED" }],
      },
    };
    expect(validateExtractionForSheet(punchOnly)).toEqual({
      valid: false,
      status: "needs_review",
      reason: "Which punch category — First Punch or Second Punch?",
    });

    // 4. Low confidence with ALL required fields still triggers confidence guard
    const lowConfComplete: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Header 1 ka 2nd punch change hua",
      summary: "Header 1 2nd punch",
      confidence: 0.55,
      missing_or_uncertain_fields: [],
      extracted: {
        date: "2026-12-25",
        tooling_events: [{ machine: "HEADER 1", tool: "2ND PUNCH", action: "REPLACED" }],
      },
    };
    expect(validateExtractionForSheet(lowConfComplete)).toEqual({
      valid: false,
      status: "needs_review",
      reason: "Low extraction confidence; please verify.",
    });

    // 5. Unknown action asks what happened
    const unknownAction: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Header 1 ka 2nd punch kuch hua",
      summary: "Unknown action",
      confidence: 0.6,
      missing_or_uncertain_fields: [],
      extracted: {
        date: "2026-12-25",
        tooling_events: [{ machine: "HEADER 1", tool: "2ND PUNCH", action: "SOMETHING" }],
      },
    };
    expect(validateExtractionForSheet(unknownAction)).toEqual({
      valid: false,
      status: "needs_review",
      reason: "What happened to the tool — replaced, repaired, adjusted, installed, or removed?",
    });
  });

  it("merges multi-turn Tooling clarifications safely with 15-min window, strict sender/conversation isolation, and ambiguity guard", async () => {
    const pendingAmbiguousPunch: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Header one ka punch change hua",
      summary: "Header 1 punch",
      confidence: 0.5,
      missing_or_uncertain_fields: ["tool"],
      extracted: {
        date: "2026-12-25",
        tooling_events: [{ machine: "HEADER 1", tool: "punch", action: "REPLACED" }],
      },
    };
    const replySecondPunch: AiExtractionResult = {
      category: "TOOLING",
      transcript: "Second punch",
      summary: "Second punch",
      confidence: 0.5,
      missing_or_uncertain_fields: ["machine"],
      extracted: {
        date: "2026-12-25",
        tooling_events: [{ machine: null, tool: "SECOND PUNCH", action: "REPLACED" }],
      },
    };
    const mergedSecond = mergePendingToolingClarification({
      pending: pendingAmbiguousPunch,
      reply: replySecondPunch,
    });
    expect(validateExtractionForSheet(mergedSecond)).toEqual({ valid: true });
    expect((mergedSecond.extracted.tooling_events as Array<Record<string, unknown>>)[0]).toMatchObject({
      machine: "HEADER 1",
      tool: "SECOND PUNCH",
      action: "REPLACED",
    });

    // First Punch variant
    const mergedFirst = mergePendingToolingClarification({
      pending: pendingAmbiguousPunch,
      reply: {
        ...replySecondPunch,
        extracted: { date: "2026-12-25", tooling_events: [{ machine: null, tool: "FIRST PUNCH", action: "REPLACED" }] },
      },
    });
    expect(validateExtractionForSheet(mergedFirst)).toEqual({ valid: true });

    // Missing machine + Header 2 reply
    const mergedMachine = mergePendingToolingClarification({
      pending: {
        ...pendingAmbiguousPunch,
        extracted: { date: "2026-12-25", tooling_events: [{ machine: null, tool: "FIRST PUNCH", action: "REPLACED" }] },
      },
      reply: {
        ...replySecondPunch,
        extracted: { date: "2026-12-25", tooling_events: [{ machine: "Header 2", tool: null, action: "REPLACED" }] },
      },
    });
    expect(validateExtractionForSheet(mergedMachine)).toEqual({ valid: true });
    expect((mergedMachine.extracted.tooling_events as Array<Record<string, unknown>>)[0]).toMatchObject({
      machine: "Header 2",
      tool: "FIRST PUNCH",
    });

    const nowMs = Date.parse("2026-12-25T12:30:00.000Z");
    const makeDoc = (id: string, senderId: string, convId: string | null, createdIso: string) => ({
      document: {
        name: `projects/p/databases/(default)/documents/ops_messages/${id}`,
        fields: {
          sender_id: { stringValue: senderId },
          conversation_staff_id: convId ? { stringValue: convId } : { nullValue: null },
          created_at: { timestampValue: createdIso },
          ai_extracted: {
            mapValue: {
              fields: {
                category: { stringValue: "TOOLING" },
                summary: { stringValue: "Header 1 punch" },
                confidence: { doubleValue: 0.5 },
                extracted: {
                  mapValue: {
                    fields: {
                      date: { stringValue: "2026-12-25" },
                      tooling_events: {
                        arrayValue: {
                          values: [
                            {
                              mapValue: {
                                fields: {
                                  machine: { stringValue: "HEADER 1" },
                                  tool: { stringValue: "punch" },
                                  action: { stringValue: "REPLACED" },
                                },
                              },
                            },
                          ],
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const runMock = (rows: unknown[]): typeof fetch => async (url) => {
      if (String(url).includes(":runQuery")) {
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          fields: {
            sender_id: { stringValue: "owner-1" },
            conversation_staff_id: { nullValue: null },
          },
        }),
        { status: 200 },
      );
    };

    // Expired (> 15 min) -> none
    expect(
      await findAndResolvePendingToolingContext({
        projectId: "p",
        accessToken: "t",
        currentMessageId: "reply-1",
        replyExtraction: replySecondPunch,
        nowMs,
        fetchFn: runMock([makeDoc("old-1", "owner-1", null, "2026-12-25T12:10:00.000Z")]),
      }),
    ).toEqual({ status: "none" });

    // Different sender / staff conversation -> none
    expect(
      await findAndResolvePendingToolingContext({
        projectId: "p",
        accessToken: "t",
        currentMessageId: "reply-1",
        replyExtraction: replySecondPunch,
        nowMs,
        fetchFn: runMock([
          makeDoc("other-sender", "staff-1", "staff-1", "2026-12-25T12:25:00.000Z"),
          makeDoc("other-conv", "owner-1", "staff-1", "2026-12-25T12:25:00.000Z"),
        ]),
      }),
    ).toEqual({ status: "none" });

    // Multiple pending candidates -> ambiguous (never guesses)
    expect(
      await findAndResolvePendingToolingContext({
        projectId: "p",
        accessToken: "t",
        currentMessageId: "reply-1",
        replyExtraction: replySecondPunch,
        nowMs,
        fetchFn: runMock([
          makeDoc("p-1", "owner-1", null, "2026-12-25T12:25:00.000Z"),
          makeDoc("p-2", "owner-1", null, "2026-12-25T12:26:00.000Z"),
        ]),
      }),
    ).toMatchObject({ status: "ambiguous" });

    // Single valid candidate -> resolved with originalMessageId preserved
    const resolved = await findAndResolvePendingToolingContext({
      projectId: "p",
      accessToken: "t",
      currentMessageId: "reply-1",
      replyExtraction: replySecondPunch,
      nowMs,
      fetchFn: runMock([makeDoc("orig-1", "owner-1", null, "2026-12-25T12:25:00.000Z")]),
    });
    expect(resolved).toMatchObject({ status: "resolved", originalMessageId: "orig-1" });
  });

  it("handles rural Hindi/Marathi/Hinglish machine & action phrases and preserves remarks", () => {
    expect(normalizeToolingMachine("Header one")).toBe("HEADER 1");
    expect(normalizeToolingMachine("rolling machine number teen")).toBe("ROLLING 3");
    expect(normalizeToolingAction("badal diya")).toBe("REPLACED");
    expect(normalizeToolingAction("बदलला")).toBe("REPLACED");
    expect(normalizeToolingAction("रिपेअर")).toBe("REPAIRED");
    expect(normalizeToolingAction("लावला")).toBe("INSTALLED");

    const repairWithNote = validateExtractionForSheet({
      category: "TOOLING",
      transcript: "Rolling 3 ka die repair hua, crack tha",
      summary: "Rolling 3 die repair",
      confidence: 0.92,
      missing_or_uncertain_fields: [],
      extracted: {
        date: "2026-12-25",
        tooling_events: [
          {
            machine: "rolling machine number teen",
            tool: "die",
            action: "REPAIRED",
            notes: "crack tha",
          },
        ],
      },
    });
    expect(repairWithNote).toEqual({ valid: true });
  });

  it("handles missing, valid, and invalid replacement dates without inventing today's date", () => {
    expect(isValidCalendarDate("2026-12-26")).toBe(true);
    expect(isValidCalendarDate("2026-02-31")).toBe(false);
    expect(isValidCalendarDate("2026-13-01")).toBe(false);
    expect(isValidCalendarDate("26-12-2026")).toBe(false);
    expect(isValidCalendarDate("")).toBe(false);
    expect(isValidCalendarDate(null)).toBe(false);

    // 1. Exact reported case: "header 1 second punch change" with no date
    const missingDate: AiExtractionResult = {
      category: "TOOLING",
      transcript: "header 1 second punch change",
      summary: "Header 1 second punch changed",
      confidence: 0.92,
      missing_or_uncertain_fields: ["date"],
      extracted: {
        date: null,
        tooling_events: [{ machine: "HEADER 1", tool: "2ND PUNCH", action: "CHANGED", date: null }],
      },
    };
    expect(validateExtractionForSheet(missingDate)).toEqual({
      valid: false,
      status: "needs_review",
      reason: "Which date was this tool changed? Please share the date (YYYY-MM-DD).",
    });

    // 2. Invalid date format
    const badFormat: AiExtractionResult = {
      ...missingDate,
      missing_or_uncertain_fields: [],
      extracted: {
        date: "26-12-2026",
        tooling_events: [{ machine: "HEADER 1", tool: "2ND PUNCH", action: "CHANGED", date: "26-12-2026" }],
      },
    };
    expect(validateExtractionForSheet(badFormat)).toEqual({
      valid: false,
      status: "needs_review",
      reason: 'Tooling event #1 has invalid replacement date "26-12-2026" (expected a valid YYYY-MM-DD date).',
    });

    // 3. Impossible calendar date
    const impossibleDate: AiExtractionResult = {
      ...missingDate,
      missing_or_uncertain_fields: [],
      extracted: {
        date: "2026-02-31",
        tooling_events: [{ machine: "HEADER 1", tool: "2ND PUNCH", action: "CHANGED", date: "2026-02-31" }],
      },
    };
    expect(validateExtractionForSheet(impossibleDate)).toEqual({
      valid: false,
      status: "needs_review",
      reason: 'Tooling event #1 has invalid replacement date "2026-02-31" (expected a valid YYYY-MM-DD date).',
    });

    // 4. Multi-turn reply with valid date resolves pending missing-date entry
    const dateReply: AiExtractionResult = {
      category: "general_chat",
      transcript: "2026-12-26",
      summary: "Date clarification",
      confidence: 0.9,
      missing_or_uncertain_fields: [],
      extracted: { date: "2026-12-26" },
    };
    const mergedFromMissing = mergePendingToolingClarification({
      pending: missingDate,
      reply: dateReply,
    });
    expect(validateExtractionForSheet(mergedFromMissing)).toEqual({ valid: true });
    expect((mergedFromMissing.extracted.tooling_events as Array<Record<string, unknown>>)[0]).toMatchObject({
      machine: "HEADER 1",
      tool: "2ND PUNCH",
      action: "CHANGED",
      date: "2026-12-26",
    });

    // 5. Multi-turn reply with valid date replaces invalid pending date without overwriting machine/tool
    const mergedFromInvalid = mergePendingToolingClarification({
      pending: impossibleDate,
      reply: dateReply,
    });
    expect(validateExtractionForSheet(mergedFromInvalid)).toEqual({ valid: true });
    expect((mergedFromInvalid.extracted.tooling_events as Array<Record<string, unknown>>)[0]).toMatchObject({
      machine: "HEADER 1",
      tool: "2ND PUNCH",
      date: "2026-12-26",
    });
  });
});
