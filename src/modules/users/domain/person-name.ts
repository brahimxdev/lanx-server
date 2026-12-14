/** A person's name as one string: `"Ada Lovelace"`, or `"Ada"` without a last name. */
export const fullName = (firstName: string, lastName: string | null | undefined): string =>
  lastName ? `${firstName} ${lastName}` : firstName;
