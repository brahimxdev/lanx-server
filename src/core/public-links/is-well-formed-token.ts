const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const isWellFormedToken = (token: string): boolean => TOKEN_PATTERN.test(token);
