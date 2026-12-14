/** The client's COYs (companies) and how a recorded unit relates to them. */

/** The six COYs (companies), as named by the client. */
export const COMPANIES = [
  'Alpha',
  'Bravo',
  'Charlie',
  'Delta',
  'HQ',
  'SP',
] as const;
export type Company = (typeof COMPANIES)[number];

/** Names used by earlier builds and still on older records. */
const FORMER_COMPANIES: Readonly<Record<string, Company>> = {
  echo: 'HQ',
  foxtrot: 'SP',
};

const coyName = (unit: string) =>
  unit
    .trim()
    .toLowerCase()
    .replace(/\s+coy$/, '');

/**
 * The COY a recorded unit names — only when the unit is exactly a COY name
 * ("Alpha", "HQ COY"). Anything else is not a COY: null, never guessed.
 */
export function companyOf(unit: string | null | undefined): Company | null {
  const name = coyName(unit ?? '');
  return (
    COMPANIES.find(c => c.toLowerCase() === name) ??
    FORMER_COMPANIES[name] ??
    null
  );
}

/**
 * A stored unit as it is called now: exactly "Echo" / "Foxtrot" read HQ / SP,
 * so patients saved before the COYs were renamed show the new name.
 */
export const currentUnitName = (unit: string): string =>
  FORMER_COMPANIES[coyName(unit)] ?? unit;
