/**
 * Tobacco components: a classification of each bale (Lamina, Fines, Short Stems, Long Stems, Mixed Stem) next to its buyer grade and TIMB
 * grade. The LIST is configurable per company; no processing rule is attached to a component. A bale stores the component's `code`.
 */
export const DEFAULT_TOBACCO_COMPONENTS: ReadonlyArray<{ code: string; name: string }> = [
  { code: "LAMINA", name: "Lamina" },
  { code: "FINES", name: "Fines" },
  { code: "SHORT_STEMS", name: "Short Stems" },
  { code: "LONG_STEMS", name: "Long Stems" },
  { code: "MIXED_STEM", name: "Mixed Stem" },
];

export interface TobaccoComponentDto {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
  active: boolean;
  /** Bales carrying this component (any status). */
  bales: number;
}

/** What a bulk "set component" did: how many bales changed, how many already had it, and which were refused and why. */
export interface ComponentAssignResultDto {
  component: string | null;
  changed: number;
  unchanged: number;
  skipped: Array<{ barcode: string; code: string; message: string }>;
}
