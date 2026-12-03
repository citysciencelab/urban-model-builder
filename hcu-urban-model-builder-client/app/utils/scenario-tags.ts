// Tags are free labels on input parameters (node `data.tags`). Like every
// chrome element they are monochrome (UMB Design System: colour belongs to
// node types).
export const MAX_TAG_LENGTH = 40;

/** Trims and collapses whitespace; returns null for an empty tag. */
export function normalizeTag(value: string) {
  const tag = value.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH);
  return tag || null;
}
