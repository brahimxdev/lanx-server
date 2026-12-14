// \, % and _ are escaped, so 50% finds "50%" and not everything starting with "50".
export const toLikePattern = (q: string): string => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
