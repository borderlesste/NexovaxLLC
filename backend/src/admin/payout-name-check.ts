/** Does the holder of a payout method carry a name the store already gave us? It only advises: an administrator decides. */
export type NameMatch = 'match' | 'partial' | 'none';
export type NameSource = 'OWNER' | 'LEGAL' | 'TAX_FORM';
export interface NameCheck {
  source: NameSource;
  /** Null when the store has not given that name. */
  name: string | null;
  result: NameMatch | null;
  /** W9, W8BEN or W8BENE; only for the tax form. */
  form?: string | null;
  /** The tax form was signed but nobody has approved it yet. */
  unreviewed?: boolean;
}
export interface StoreNames {
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  legal_name: string | null;
  form_type: string | null;
  form_status: string | null;
  form_name: string | null;
  form_business_name: string | null;
}

/** Words that link names and say nothing about who it is. */
const LINKS = new Set(['de', 'del', 'la', 'las', 'los', 'da', 'do', 'dos', 'das', 'du', 'y', 'e', 'and', 'et', 'the']);
/** Kinds of company, with their long forms; "SA" and "CO" stay as words because they are surnames or initials too. */
const COMPANY: Record<string, string> = {
  llc: 'llc', inc: 'inc', incorporated: 'inc', corp: 'corp', corporation: 'corp', ltd: 'ltd', limited: 'ltd', lp: 'lp', llp: 'llp',
  srl: 'srl', sas: 'sas', eirl: 'eirl', ltda: 'ltda', eireli: 'eireli',
};

function parse(name: string) {
  const all = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’`.]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const words = all.filter((w) => !LINKS.has(w));
  const core = words.filter((w) => !COMPANY[w]);
  return { words: core.length ? core : words.length ? words : all, kind: core.length ? COMPANY[words.find((w) => COMPANY[w]) ?? ''] ?? null : null };
}

/** One letter changed, added, missing or swapped with the next one. */
function oneLetterApart(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

/**
 * match: the same words in any order, ignoring accents, capitals, punctuation and the kind of company.
 * partial: the shorter name fits in the longer one (a missing middle name or surname, an initial, one wrong letter).
 */
export function matchNames(a: string, b: string): NameMatch {
  const [x, y] = [parse(a), parse(b)];
  if (!x.words.length || !y.words.length) return 'none';
  const key = (w: string[]) => [...w].sort().join(' ');
  if (key(x.words) === key(y.words) || x.words.join('') === y.words.join('')) return x.kind && y.kind && x.kind !== y.kind ? 'partial' : 'match';
  const [short, long] = x.words.length <= y.words.length ? [x.words, [...y.words]] : [y.words, [...x.words]];
  if (short.length < 2) return 'none';
  const take = (test: (w: string) => boolean) => {
    const i = long.findIndex(test);
    if (i >= 0) long.splice(i, 1);
    return i >= 0;
  };
  // Exact words first, so that an initial or a misspelling cannot use up the word that belongs to another one.
  const rest = short.filter((w) => !take((l) => l === w));
  if (!short.some((w) => w.length > 1 && !rest.includes(w))) return 'none';
  const close = (w: string, l: string) =>
    w.length === 1 || l.length === 1 ? w[0] === l[0] : Math.min(w.length, l.length) >= 5 && oneLetterApart(w, l);
  return rest.every((w) => take((l) => close(w, l))) ? 'partial' : 'none';
}

const RANK: Record<NameMatch, number> = { match: 2, partial: 1, none: 0 };

/** Compares the holder with the owner of the store, its legal name and the name on its tax form. */
export function checkHolder(holder: string | null | undefined, s: StoreNames): NameCheck[] {
  // Of the names a source has, the one closest to the holder is shown.
  const best = (source: NameSource, names: (string | null | undefined)[]): NameCheck => {
    const given = names.map((n) => n?.trim()).filter((n): n is string => !!n);
    if (!given.length) return { source, name: null, result: null };
    if (!holder?.trim()) return { source, name: given[0]!, result: null };
    const [top] = given.map((name) => ({ name, result: matchNames(holder, name) })).sort((a, b) => RANK[b.result] - RANK[a.result]);
    return { source, ...top! };
  };
  return [
    best('OWNER', [[s.first_name, s.last_name].filter((n) => n?.trim()).join(' '), s.display_name]),
    best('LEGAL', [s.legal_name]),
    { ...best('TAX_FORM', [s.form_name, s.form_business_name]), form: s.form_type, unreviewed: s.form_status === 'SUBMITTED' },
  ];
}
