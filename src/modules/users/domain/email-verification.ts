
export interface EmailVerificationState {
  emailVerifiedAt: Date | null;
}


export const isEmailVerified = (user: EmailVerificationState): boolean =>
  user.emailVerifiedAt !== null;

export const canRequestVerification = (user: EmailVerificationState): boolean =>
  !isEmailVerified(user);

export const isVerificationNoOp = (user: EmailVerificationState): boolean => isEmailVerified(user);

export const initialEmailVerifiedAt = (providerEmailVerified: boolean, now: Date): Date | null =>
  providerEmailVerified ? now : null;
