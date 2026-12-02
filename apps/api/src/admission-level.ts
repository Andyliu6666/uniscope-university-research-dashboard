// The catalogue groups postgraduate awards together. Admissions filters distinguish doctorates.
export function catalogueLevelFor(
  level: 'undergraduate' | 'graduate' | 'doctoral',
): 'undergraduate' | 'graduate';
export function catalogueLevelFor(level: string): string;
export function catalogueLevelFor(level: string) {
  return level === 'doctoral' ? 'graduate' : level;
}
