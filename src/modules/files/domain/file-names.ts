export const MAX_ORIGINAL_NAME_LENGTH = 255;
export const FALLBACK_FILE_NAME = "file";

// C0 controls, DEL and C1 controls: matching them is the point.
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;
const PATH_SEPARATORS = /[/\\]/;

export const cleanOriginalName = (input: string): string => {
  const withoutControls = input.replace(CONTROL_CHARACTERS, "");
  const baseName = withoutControls.split(PATH_SEPARATORS).at(-1) ?? "";
  const cleaned = baseName.trim().replace(/^\.+/, "").trim();
  const capped = Array.from(cleaned).slice(0, MAX_ORIGINAL_NAME_LENGTH).join("").trimEnd();
  return capped || FALLBACK_FILE_NAME;
};
