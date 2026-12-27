const dateFormatters = new Map<string, Intl.DateTimeFormat>();

const dateFormatterFor = (timeZone: string): Intl.DateTimeFormat => {
  let formatter = dateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateFormatters.set(timeZone, formatter);
  }
  return formatter;
};

export const todayIn = (timeZone: string, now: Date): string =>
  dateFormatterFor(timeZone).format(now);

export const addDays = (dateOn: string, days: number): string => {
  const date = new Date(`${dateOn}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
