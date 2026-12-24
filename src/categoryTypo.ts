// Typo fallback for normalized Hebrew product phrases. Use the strongest alias per
// department rather than adding up aliases (larger departments should not win ties).
const hebrewPhrase = /^[א-ת]+(?: [א-ת]+)*$/u;
const maxEdits = 2;
const minScore = 0.85;
const minLead = 0.08;
const minLength = 7;
const maxLength = 40;

// Banded edit distance, with adjacent transpositions. Distances above two edits
// cannot qualify or be a runner-up in the intentionally narrow search radius.
function nearbyDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > maxEdits) return maxEdits + 1;
  if (a === b) return 0;
  const outside = maxEdits + 1;
  let previous = new Uint8Array(b.length + 1).fill(outside);
  let older = new Uint8Array(b.length + 1).fill(outside);
  let next = new Uint8Array(b.length + 1);
  for (let j = 0; j <= Math.min(b.length, maxEdits); j++) previous[j] = j;
  for (let i = 1; i <= a.length; i++) {
    next.fill(outside);
    if (i <= maxEdits) next[0] = i;
    for (let j = Math.max(1, i - maxEdits); j <= Math.min(b.length, i + maxEdits); j++) {
      const ac = a[i - 1], bc = b[j - 1];
      // Spaces are meaningful: do not insert, remove, or transpose word breaks.
      const replace = ac === bc ? previous[j - 1] : ac === ' ' || bc === ' ' ? outside : previous[j - 1] + 1;
      const insert = bc === ' ' ? outside : next[j - 1] + 1;
      const remove = ac === ' ' ? outside : previous[j] + 1;
      const transpose = i > 1 && j > 1 && ac !== ' ' && bc !== ' ' && a[i - 2] === bc && b[j - 2] === ac
        ? older[j - 2] + 1 : outside;
      next[j] = Math.min(outside, replace, insert, remove, transpose);
    }
    const reused = older;
    older = previous; previous = next; next = reused;
  }
  return previous[b.length];
}

export function buildHebrewTypoMatcher<T extends string>(entries: ReadonlyMap<string,T>) {
  type Alias = { name: string; department: T };
  const lengths = new Map<number, Map<number, Alias[]>>();
  const cache = new Map<string, T | undefined>();
  for (const [name, department] of entries) {
    if (!hebrewPhrase.test(name) || name.length > maxLength + maxEdits) continue;
    const words = name.split(' ').length;
    let byLength = lengths.get(words);
    if (!byLength) { byLength = new Map(); lengths.set(words, byLength); }
    const group = byLength.get(name.length);
    if (group) group.push({name,department});
    else byLength.set(name.length,[{name,department}]);
  }
  return (name: string): T | undefined => {
    if (name.length < minLength || name.length > maxLength || !hebrewPhrase.test(name)) return undefined;
    if (cache.has(name)) return cache.get(name);
    const candidates = lengths.get(name.split(' ').length);
    if (!candidates) return undefined;
    const initials = name.split(' ').map(word => word[0]).join('');
    const best = new Map<T, { score: number; edits: number; sameInitials: boolean }>();
    for (let length = name.length - maxEdits; length <= name.length + maxEdits; length++) {
      for (const alias of candidates.get(length) ?? []) {
        const edits = nearbyDistance(name, alias.name);
        if (edits > maxEdits) continue;
        const score = 1 - edits / Math.max(name.length, length);
        const sameInitials = alias.name.split(' ').map(word => word[0]).join('') === initials;
        const previous = best.get(alias.department);
        if (!previous || score > previous.score || (score === previous.score && sameInitials)) {
          best.set(alias.department,{score,edits,sameInitials});
        }
      }
    }
    const [winner, runnerUp] = [...best].sort((a,b) => b[1].score - a[1].score);
    // An edit at the start of a Hebrew word can turn it into another word or
    // remove a meaningful attached preposition. Keep it as a competitor but never accept it.
    const department = winner && winner[1].sameInitials && winner[1].edits <= 1 && winner[1].score >= minScore &&
      (!runnerUp || winner[1].score - runnerUp[1].score >= minLead) ? winner[0] : undefined;
    if (cache.size >= 256) cache.clear();
    cache.set(name, department);
    return department;
  };
}
