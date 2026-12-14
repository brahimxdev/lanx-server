// Sign-in doesn't enforce the policy, so old passwords keep working.
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

// Code points, not graphemes: the policy bounds what gets hashed.
// oxlint-disable-next-line typescript/no-misused-spread
export const passwordLength = (password: string): number => [...password].length;

export const isAcceptablePassword = (password: string): boolean => {
  const length = passwordLength(password);
  return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH;
};

export const isCheckablePassword = (password: string): boolean => {
  const length = passwordLength(password);
  return length >= 1 && length <= PASSWORD_MAX_LENGTH;
};
