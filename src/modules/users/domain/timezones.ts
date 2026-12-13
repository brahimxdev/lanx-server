/** The default for a user who gives none: the `users.timezone` column default. */
export const DEFAULT_TIMEZONE = "UTC";

/**
 * IANA zones the runtime knows, plus `UTC`, which `Intl.supportedValuesOf` leaves out on some
 * runtimes. A zone outside this set would make date formatting throw later.
 */
export const SUPPORTED_TIMEZONES: ReadonlySet<string> = new Set([
  DEFAULT_TIMEZONE,
  ...Intl.supportedValuesOf("timeZone"),
]);

export const isSupportedTimezone = (tz: string): boolean => SUPPORTED_TIMEZONES.has(tz);
