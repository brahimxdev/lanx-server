/**
 * A pattern for `ILIKE … ESCAPE '\'` that matches `q` literally anywhere in the column: `\`, `%`
 * and `_` are escaped, so `50%` finds the text "50%" and not everything starting with "50".
 */
export const toLikePattern = (q: string): string => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
