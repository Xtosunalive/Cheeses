export const CONCEPT_PALETTE_SIZE = 8;

export interface ConceptPaletteVars {
  bg: string;
  activeBg: string;
  border: string;
  text: string;
  dot: string;
  line: string;
}

export function getConceptPaletteVars(colorIndex: number): ConceptPaletteVars {
  const slot = ((colorIndex % CONCEPT_PALETTE_SIZE) + CONCEPT_PALETTE_SIZE) % CONCEPT_PALETTE_SIZE;
  return {
    bg: `var(--concept-c${slot}-bg)`,
    activeBg: `var(--concept-c${slot}-active-bg)`,
    border: `var(--concept-c${slot}-border)`,
    text: `var(--concept-c${slot}-text)`,
    dot: `var(--concept-c${slot}-dot)`,
    line: `var(--concept-c${slot}-line)`,
  };
}
