export interface ErrorDefinition {
  readonly status: number;
  readonly title: string;
  /** Default detail; a throw site may override it. */
  readonly detail: string;
}

/** An error definition that knows its own code, ready to pass to `AppException`. */
export type DefinedError<C extends string = string> = ErrorDefinition & { readonly code: C };

type WithCodes<T extends Record<string, ErrorDefinition>> = {
  readonly [K in keyof T & string]: T[K] & { readonly code: K };
};

const withCodes = <T extends Record<string, ErrorDefinition>>(defs: T): WithCodes<T> =>
  Object.freeze(
    Object.fromEntries(Object.entries(defs).map(([code, def]) => [code, { ...def, code }])),
  ) as WithCodes<T>;

/** Platform error codes (no module prefix). Only `core/errors` should use this. */
export const defineErrors = <const T extends Record<string, ErrorDefinition>>(defs: T) =>
  withCodes(defs);

/**
 * A module's error codes. Every code must start with `<prefix>_`, so codes from
 * different modules can never collide: `defineModuleErrors("INVOICE", { INVOICE_NOT_EDITABLE: ... })`.
 */
export const defineModuleErrors = <
  const P extends string,
  const T extends Record<string, ErrorDefinition>,
>(
  _prefix: P,
  // A key without the prefix maps to `never`, so its definition fails to type-check.
  defs: T & { readonly [K in keyof T]: K extends `${P}_${string}` ? ErrorDefinition : never },
) => withCodes<T>(defs);

export const errorTypeUri = (code: string) =>
  `https://docs.lanx.app/errors/${code.toLowerCase().replaceAll("_", "-")}`;
