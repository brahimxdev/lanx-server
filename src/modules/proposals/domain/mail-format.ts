const LOCALE = "en-GB";

const DATE_ON = new Intl.DateTimeFormat(LOCALE, { dateStyle: "long", timeZone: "UTC" });

export const formatDateOn = (dateOn: string): string =>
  DATE_ON.format(new Date(`${dateOn}T00:00:00.000Z`));

export const formatInstantIn = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat(LOCALE, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone,
  }).format(at) + ` (${timeZone})`;

export const fromNameFor = (businessName: string): string =>
  `${businessName} via Lanx`.slice(0, 100);
