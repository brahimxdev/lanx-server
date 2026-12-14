// The users.timezone column default.
export const DEFAULT_TIMEZONE = "UTC";

// Intl.supportedValuesOf leaves out UTC on some runtimes.
export const SUPPORTED_TIMEZONES: ReadonlySet<string> = new Set([
  DEFAULT_TIMEZONE,
  ...Intl.supportedValuesOf("timeZone"),
]);

export const isSupportedTimezone = (tz: string): boolean => SUPPORTED_TIMEZONES.has(tz);
