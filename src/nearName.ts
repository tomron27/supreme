import { nameKey } from './model';

const finals: Record<string, string> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
const letters = (name: string) => nameKey(name).normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[ךםןףץ]/g, letter => finals[letter]);
const hebrewWord = /^[א-ת]+$/;
function stem(word: string) {
  for (const tail of ['ימ', 'ות', 'ה', 'ת']) {
    if (word.endsWith(tail) && word.length - tail.length >= 3) return word.slice(0, -tail.length);
  }
  return word;
}
function oneEdit(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let index = 0;
  while (index < a.length && a[index] === b[index]) index++;
  if (a.length === b.length) return a.slice(index + 1) === b.slice(index + 1);
  if (a.length < b.length) return a.slice(index) === b.slice(index + 1);
  return a.slice(index + 1) === b.slice(index);
}

// A warning, never an automatic merger. Multiword names (varieties, brands,
// sizes) are left alone. Removing Hebrew endings is only a suggestion signal.
export function likelyDuplicate(entered: string, candidates: string[]): string | undefined {
  const target = letters(entered);
  if (!hebrewWord.test(target) || target.length < 3) return;
  const entries = candidates.filter(name => name !== entered).map(name => ({ name, word: letters(name) })).filter(({ word }) => hebrewWord.test(word));
  return entries.find(({ word }) => word === target)?.name ??
    entries.find(({ word }) => stem(word) === stem(target))?.name ??
    entries.find(({ word }) => target.length >= 5 && word.length >= 5 && target.slice(0, 2) === word.slice(0, 2) && oneEdit(target, word))?.name;
}
