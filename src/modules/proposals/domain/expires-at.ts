const DAY_MS = 24 * 60 * 60 * 1000;

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

const cached = (
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat => {
  let formatter = cache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", { timeZone, ...options });
    cache.set(timeZone, formatter);
  }
  return formatter;
};

const offsetMsAt = (instant: Date, timeZone: string): number => {
  const name = cached(offsetFormatters, timeZone, { timeZoneName: "longOffset" })
    .formatToParts(instant)
    .find((part) => part.type === "timeZoneName")?.value;
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name ?? "");
  if (!match) return 0;
  const [, sign, hours = "0", minutes = "0"] = match;
  const offset = (Number(hours) * 60 + Number(minutes)) * 60_000;
  return sign === "-" ? -offset : offset;
};

export const todayIn = (timeZone: string, now: Date): string =>
  cached(dateFormatters, timeZone, { year: "numeric", month: "2-digit", day: "2-digit" }).format(
    now,
  );

// A DST change that night gives two candidate offsets; if midnight is skipped only the later one is on the next day.
export const expiresAtFor = (validUntilOn: string, timeZone: string): Date => {
  const nextMidnightUtc = Date.parse(`${validUntilOn}T00:00:00.000Z`) + DAY_MS;
  const nextDay = new Date(nextMidnightUtc).toISOString().slice(0, 10);
  const first = nextMidnightUtc - offsetMsAt(new Date(nextMidnightUtc), timeZone);
  const second = nextMidnightUtc - offsetMsAt(new Date(first), timeZone);
  const [early, late] = first <= second ? [first, second] : [second, first];
  const start = todayIn(timeZone, new Date(early)) === nextDay ? early : late;
  return new Date(start);
};
