export const fullName = (firstName: string, lastName: string | null | undefined): string =>
  lastName ? `${firstName} ${lastName}` : firstName;
