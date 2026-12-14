// users_first_name_length_check and users_last_name_length_check.
const NAME_MAX_LENGTH = 100;

export interface ProviderNameClaims {
  name?: string | undefined;
  claims: Record<string, unknown>;
}

export interface PersonNames {
  firstName: string;
  lastName: string | null;
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const clip = (value: string): string => Array.from(value).slice(0, NAME_MAX_LENGTH).join("");

// given_name/family_name, else name split at its first space, else the email's local part.
export const profileNames = (profile: ProviderNameClaims, email: string): PersonNames => {
  const given = text(profile.claims["given_name"]);
  if (given) {
    const family = text(profile.claims["family_name"]);
    return { firstName: clip(given), lastName: family ? clip(family) : null };
  }

  const name = text(profile.name);
  if (name) {
    const [first = name, ...rest] = name.split(/\s+/);
    return { firstName: clip(first), lastName: rest.length > 0 ? clip(rest.join(" ")) : null };
  }

  return { firstName: clip(email.split("@")[0] || email), lastName: null };
};
