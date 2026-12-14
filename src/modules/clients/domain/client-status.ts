export const CLIENT_STATUSES = ["active", "archived"] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

export type ClientAction = "archive" | "restore";

// Creating a client inserts an `active` row; it's not a transition. Both actions are idempotent:
// repeating one is a no-op, so there's no invalid-state error and no `assertTransition`.

const TRANSITIONS: Readonly<
  Record<ClientAction, { from: readonly ClientStatus[]; to: ClientStatus }>
> = {
  archive: { from: ["active"], to: "archived" },
  restore: { from: ["archived"], to: "active" },
};

/** The statuses `action` may start from, for the repository's conditional update. */
export const allowedFrom = (action: ClientAction): readonly ClientStatus[] =>
  TRANSITIONS[action].from;

export const canTransition = (from: ClientStatus, action: ClientAction): boolean =>
  TRANSITIONS[action].from.includes(from);

/** The status `action` leads to. */
export const targetOf = (action: ClientAction): ClientStatus => TRANSITIONS[action].to;
