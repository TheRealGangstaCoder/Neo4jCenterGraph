/**
 * Repo → color assignment. Validated categorical palette (CVD-safe ordering;
 * light/dark are the same hues stepped per surface — do not reorder or cycle).
 * Slots are assigned to repos in first-seen order and stay stable thereafter;
 * repos beyond slot 8 fold into the "other" gray.
 */
export const REPO_COLORS = {
  light: ["#2a78d6", "#1baf7a", "#eda100", "#008300", "#4a3aa7", "#e34948", "#e87ba4", "#eb6834"],
  dark: ["#3987e5", "#199e70", "#c98500", "#008300", "#9085e9", "#e66767", "#d55181", "#d95926"],
  otherLight: "#898781",
  otherDark: "#898781",
} as const;

const assignments = new Map<string, number>();

/** Stable color for a repo name; identical across light/dark (same slot). */
export function colorForRepo(repo: string, mode: "light" | "dark" = "dark"): string {
  let slot = assignments.get(repo);
  if (slot === undefined) {
    slot = assignments.size;
    assignments.set(repo, slot);
  }
  const palette = REPO_COLORS[mode];
  return slot < palette.length ? palette[slot] : mode === "dark" ? REPO_COLORS.otherDark : REPO_COLORS.otherLight;
}
