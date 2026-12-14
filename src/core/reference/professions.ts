/** Picker sections, and the coarse segment analytics groups by. In display order. */
export const PROFESSION_CATEGORIES = [
  "development",
  "design",
  "writing",
  "marketing",
  "media",
  "business",
  "education",
  "other",
] as const;
export type ProfessionCategory = (typeof PROFESSION_CATEGORIES)[number];

interface ProfessionDefinition {
  label: string;
  category: ProfessionCategory;
}

/**
 * The professions a business profile can pick (one), keyed by a stable code. ADR-0016.
 *
 * Codes are stored in `business_profiles.profession` and used in analytics: **never rename or
 * remove one**. Labels can change freely. `other` lets the owner type their own
 * (`profession_other`); promote common answers into this list.
 */
export const PROFESSIONS = {
  web_developer: { label: "Web developer", category: "development" },
  frontend_developer: { label: "Frontend developer", category: "development" },
  backend_developer: { label: "Backend developer", category: "development" },
  mobile_developer: { label: "Mobile developer", category: "development" },
  software_engineer: { label: "Software engineer", category: "development" },
  devops_engineer: { label: "DevOps engineer", category: "development" },
  data_scientist: { label: "Data scientist", category: "development" },
  data_analyst: { label: "Data analyst", category: "development" },
  game_developer: { label: "Game developer", category: "development" },
  no_code_developer: { label: "No-code developer", category: "development" },
  qa_tester: { label: "QA tester", category: "development" },

  graphic_designer: { label: "Graphic designer", category: "design" },
  ui_ux_designer: { label: "UI/UX designer", category: "design" },
  product_designer: { label: "Product designer", category: "design" },
  brand_designer: { label: "Brand designer", category: "design" },
  illustrator: { label: "Illustrator", category: "design" },
  motion_designer: { label: "Motion designer", category: "design" },
  interior_designer: { label: "Interior designer", category: "design" },
  architect: { label: "Architect", category: "design" },
  fashion_designer: { label: "Fashion designer", category: "design" },

  copywriter: { label: "Copywriter", category: "writing" },
  content_writer: { label: "Content writer", category: "writing" },
  technical_writer: { label: "Technical writer", category: "writing" },
  editor_proofreader: { label: "Editor / proofreader", category: "writing" },
  translator: { label: "Translator", category: "writing" },
  ghostwriter: { label: "Ghostwriter", category: "writing" },

  digital_marketer: { label: "Digital marketer", category: "marketing" },
  social_media_manager: { label: "Social media manager", category: "marketing" },
  seo_specialist: { label: "SEO specialist", category: "marketing" },
  ads_specialist: { label: "Paid ads specialist", category: "marketing" },
  email_marketer: { label: "Email marketer", category: "marketing" },
  pr_specialist: { label: "PR specialist", category: "marketing" },

  photographer: { label: "Photographer", category: "media" },
  videographer: { label: "Videographer", category: "media" },
  video_editor: { label: "Video editor", category: "media" },
  animator: { label: "Animator", category: "media" },
  audio_engineer: { label: "Audio engineer", category: "media" },
  music_producer: { label: "Music producer", category: "media" },
  voice_over_artist: { label: "Voice-over artist", category: "media" },

  consultant: { label: "Consultant", category: "business" },
  virtual_assistant: { label: "Virtual assistant", category: "business" },
  project_manager: { label: "Project manager", category: "business" },
  accountant_bookkeeper: { label: "Accountant / bookkeeper", category: "business" },
  legal_consultant: { label: "Legal consultant", category: "business" },
  recruiter: { label: "Recruiter", category: "business" },
  coach: { label: "Coach", category: "business" },

  tutor: { label: "Tutor", category: "education" },
  trainer: { label: "Trainer", category: "education" },

  other: { label: "Other", category: "other" },
} as const satisfies Record<string, ProfessionDefinition>;

export type ProfessionCode = keyof typeof PROFESSIONS;

export const PROFESSION_CODES = Object.keys(PROFESSIONS) as [ProfessionCode, ...ProfessionCode[]];

/** The code that allows free text in `profession_other`. */
export const OTHER_PROFESSION = "other" satisfies ProfessionCode;

const professionCodes: ReadonlySet<string> = new Set(PROFESSION_CODES);

export const isProfessionCode = (code: string): code is ProfessionCode => professionCodes.has(code);

/**
 * What a document prints: the owner's own text for `other` (when they gave one), else the label.
 * `null` without a profession. Codes are never removed, so a stored code is always listed; if one
 * isn't (a bug), it shows as `null` rather than as its raw slug.
 */
export const professionLabel = (
  code: string | null,
  other: string | null = null,
): string | null => {
  if (code === null || !isProfessionCode(code)) return null;
  if (code === OTHER_PROFESSION && other) return other;
  return PROFESSIONS[code].label;
};
