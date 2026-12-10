import assert from "node:assert/strict";
import { calendarDay, calendarEvidence } from "./MemoryCalendar.js";

describe("historical memory calendar quality", () => {
  const written = Date.UTC(2026, 11, 8);
  it("checks all days around generated intervals, including leap days and month boundaries", () => {
    for (let n = 0; n < 48; n++) {
      const start = Date.UTC(2023, n, 27);
      const day = (i: number) =>
        new Date(start + i * 86400000).toISOString().slice(0, 10);
      for (const [word, inclusive] of [
        ["until", false],
        ["through", true],
      ] as const) {
        const result = calendarEvidence(
          "The cluster used Quartz from " +
            day(0) +
            " " +
            word +
            " " +
            day(5) +
            ".",
          Date.UTC(2027, 0, 1),
        );
        assert(result);
        for (let i = -2; i <= 7; i++)
          assert.equal(
            result.firstDay <= day(i) && day(i) <= result.lastDay,
            i >= 0 && (inclusive ? i <= 5 : i < 5),
          );
      }
    }
  });
  it("retains source wording and distinguishes a single dated event from a continuing statement", () => {
    assert.deepEqual(
      calendarEvidence("On March 1, 2026 the test passed.", written),
      {
        firstDay: "2026-03-01",
        lastDay: "2026-03-01",
        wording: "On March 1, 2026",
      },
    );
    assert.equal(
      calendarEvidence("We use Quartz since 1 March 2026.", written)?.lastDay,
      "2026-12-08",
    );
    assert.equal(
      calendarEvidence(
        "From 2026-06-01 through 2027-01-01 we use Quartz.",
        written,
      )?.lastDay,
      "2026-12-08",
    );
  });
  it("abstains for invalid, tentative, future, and ambiguous claims", () => {
    for (const text of [
      "From 2026-01-01 through 2026-03-01 at 14:30 we used Quartz.",
      "I heard they moved on March 1, 2026.",
      "I do not know whether they moved on March 1, 2026.",
      "Tomorrow I will move",
      "We plan to migrate on 2026-01-02",
      "On 2027-01-01 we moved",
      "From 2026-02-30 until 2026-03-12 we ran Quartz",
      "From 2026-01-10 until 2026-01-10 we ran Quartz",
      "We discussed Quartz last March",
      "The bill references 2026-03-01",
      "On 2026-01-01 or on 2026-04-01 we moved",
      "If we migrated on 2026-02-02, logs would show it.",
    ])
      assert.equal(calendarEvidence(text, written), undefined, text);
    assert.equal(calendarDay("2025-02-29"), undefined);
    assert.equal(calendarDay("2024-02-29"), "2024-02-29");
  });
});
