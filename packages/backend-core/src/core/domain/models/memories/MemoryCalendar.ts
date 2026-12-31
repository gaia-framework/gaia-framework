/** Calendar evidence is distinct from the time a message or revision was recorded. */
const months = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const month =
  "(?:" +
  months.map((m) => m.slice(0, 3) + "(?:" + m.slice(3) + ")?").join("|") +
  ")";
const date =
  String.raw`(?:\d{4}-\d{2}-\d{2}|` +
  month +
  String.raw`\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+` +
  month +
  String.raw`\s+\d{4})`;
export function calendarDay(s: string): string | undefined {
  let iso = s;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const words = s.toLowerCase().replace(",", "").split(/\s+/);
    if (words.length !== 3 || !/^\d{4}$/.test(words[2])) return;
    const index = months.findIndex(
      (m) =>
        [m, m.slice(0, 3)].includes(words[0]) ||
        [m, m.slice(0, 3)].includes(words[1]),
    );
    const d = /^\d{1,2}$/.test(words[0]) ? words[0] : words[1];
    if (index < 0 || !/^\d{1,2}$/.test(d)) return;
    iso = [
      words[2],
      String(index + 1).padStart(2, "0"),
      d.padStart(2, "0"),
    ].join("-");
  }
  const time = Date.parse(iso + "T00:00:00Z");
  return Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 10) === iso
    ? iso
    : undefined;
}
export interface CalendarEvidence {
  firstDay: string;
  lastDay: string;
  wording: string;
}
const range = new RegExp(
  String.raw`\b(?:from|between)\s+(` +
    date +
    String.raw`)\s+(until|through|to|and)\s+(` +
    date +
    String.raw`)\b`,
  "i",
);
const single = new RegExp(
  String.raw`\b(on|since|as of|effective(?: from)?|starting(?: on)?)\s+(` +
    date +
    String.raw`)\b`,
  "i",
);
const dateTokens = new RegExp(String.raw`\b` + date + String.raw`\b`, "gi");
export function calendarEvidence(
  quote: string,
  observedAt: number,
): CalendarEvidence | undefined {
  // A sub-day boundary cannot establish the state for an entire calendar day.
  if (
    /\b\d{1,2}:\d{2}\b|\b(?:at noon|at midnight|at \d{1,2}\s*(?:am|pm))\b/i.test(
      quote,
    )
  )
    return;
  if (
    !Number.isFinite(observedAt) ||
    /\?|\b(if|maybe|perhaps|possibly|might|could|would|will|expect(?:ed)?|plan(?:s|ned)?|hope|due|deadline|scheduled|hypothetical|uncertain|incorrect|mistaken|not sure|not certain|whether|reportedly|according to|I heard|going to|may have)\b/i.test(
      quote,
    )
  )
    return;
  const observed = new Date(observedAt).toISOString().slice(0, 10);
  const tokens = quote.match(dateTokens) ?? [];
  const interval = quote.match(range);
  let first: string | undefined, last: string | undefined, wording: string;
  if (interval && tokens.length === 2) {
    first = calendarDay(interval[1]);
    last = calendarDay(interval[3]);
    wording = interval[0];
    // "until" is exclusive. "to" is ambiguous on the final day, so omit that day.
    if (last && /^(until|to)$/i.test(interval[2]))
      last = new Date(Date.parse(last) - 86400000).toISOString().slice(0, 10);
  } else {
    const point = quote.match(single);
    if (!point || tokens.length !== 1) return;
    first = calendarDay(point[2]);
    wording = point[0];
    last = /^(on|as of)$/i.test(point[1]) ? first : observed;
  }
  if (!first || !last || first > last || first > observed) return;
  return {
    firstDay: first,
    lastDay: last < observed ? last : observed,
    wording,
  };
}
