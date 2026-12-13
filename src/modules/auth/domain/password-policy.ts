/**
 * The policy for a new password (TRD §5.3): 10 to 128 characters, no composition rules. Sign-in
 * doesn't enforce it, so old passwords keep working; it only caps the length there.
 *
 * A character is a Unicode code point, so an emoji counts once, not as its two UTF-16 units.
 */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * The length in Unicode code points. Code points on purpose, not graphemes: the policy bounds what
 * gets hashed, and a combining mark is still input the user typed.
 */
// oxlint-disable-next-line typescript/no-misused-spread
export const passwordLength = (password: string): number => [...password].length;

/** `true` for a password a new account, a reset or a change may set. */
export const isAcceptablePassword = (password: string): boolean => {
  const length = passwordLength(password);
  return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH;
};

/** `true` for a password sign-in may check: any non-empty one up to the cap. */
export const isCheckablePassword = (password: string): boolean => {
  const length = passwordLength(password);
  return length >= 1 && length <= PASSWORD_MAX_LENGTH;
};
