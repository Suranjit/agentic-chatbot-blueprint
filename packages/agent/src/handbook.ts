/** A small sample employee handbook. Milestone 2 moves documents to S3. */
export interface HandbookSection {
  id: string;
  title: string;
  text: string;
}

export const HANDBOOK: HandbookSection[] = [
  {
    id: 'handbook#leave-1',
    title: 'Annual leave allowance',
    text: 'Full-time employees receive 25 days of paid annual leave per calendar year, plus public holidays. Part-time employees receive a pro-rata allowance.',
  },
  {
    id: 'handbook#leave-2',
    title: 'Requesting leave',
    text: 'Request annual leave in the HR portal at least two weeks in advance. Your manager approves or declines within three working days.',
  },
  {
    id: 'handbook#leave-3',
    title: 'Carrying over unused leave',
    text: 'You can carry over up to five days of unused annual leave into the next year. Carried-over days must be used by 31 March, after which they expire.',
  },
  {
    id: 'handbook#sick-1',
    title: 'Sick leave',
    text: 'Tell your manager before your usual start time if you are too ill to work. A doctor’s note is required for absences longer than five working days.',
  },
  {
    id: 'handbook#remote-1',
    title: 'Remote work',
    text: 'Employees may work remotely up to three days per week with manager agreement. Core collaboration hours are 10:00 to 15:00 local time.',
  },
  {
    id: 'handbook#expenses-1',
    title: 'Expenses',
    text: 'Submit expense claims with receipts within 30 days. Travel must be booked through the company travel tool; economy class for flights under six hours.',
  },
  {
    id: 'handbook#equipment-1',
    title: 'Equipment',
    text: 'New employees receive a laptop and may claim up to 300 EUR for home-office equipment in their first year.',
  },
  {
    id: 'handbook#security-1',
    title: 'Security',
    text: 'Use the company password manager and turn on multi-factor authentication for all work accounts. Report lost devices to IT security immediately.',
  },
];

const STOP = new Set([
  'a',
  'an',
  'the',
  'of',
  'to',
  'in',
  'for',
  'and',
  'or',
  'is',
  'do',
  'i',
  'my',
  'can',
  'how',
  'what',
  'policy',
]);

const terms = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => t.replace(/(ing|ed|s)$/, ''));

/** Lexical search: rank sections by how many query terms they contain. */
export function searchHandbook(query: string, topK = 3): HandbookSection[] {
  const q = new Set(terms(query));
  if (q.size === 0) return [];
  return HANDBOOK.map((s) => {
    const words = new Set(terms(`${s.title} ${s.text}`));
    let score = 0;
    for (const t of q) if (words.has(t)) score++;
    return { s, score };
  })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(topK, 5)))
    .map((r) => r.s);
}
