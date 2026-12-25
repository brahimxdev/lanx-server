export const ACTIVITY_SUBJECT_TYPES = ["proposal", "contract", "project", "invoice"] as const;
export type ActivitySubjectType = (typeof ACTIVITY_SUBJECT_TYPES)[number];

export const ACTIVITY_ACTORS = ["owner", "client", "system"] as const;
export type ActivityActor = (typeof ACTIVITY_ACTORS)[number];

export const MAX_ACTIVITY_ACTION_LENGTH = 64;

export type ActivityData = Record<string, string | number | boolean | null>;
