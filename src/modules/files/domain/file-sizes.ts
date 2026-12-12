const UNITS = ["KiB", "MiB", "GiB"] as const;

/** `10485760` → `"10 MiB"`, `1536` → `"1.5 KiB"`, `512` → `"512 bytes"`. For messages only. */
export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;

  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  // One decimal at most, and none when it's zero: "10 MiB", not "10.0 MiB".
  return `${Number(value.toFixed(1))} ${UNITS[unit]}`;
};
