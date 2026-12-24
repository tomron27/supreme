export const MAX_NAME = 80;
export const MAX_NOTE = 160;
export const MAX_QUANTITY = 999;
// Preserve the storage key so a rename does not reset an existing list.
export const STORAGE_KEY = 'sofrim:list:v1';

export type Unit = 'each' | 'kg';
export type Purchase = { quantity: number; note: string; unit?: Unit };
export const unitOf = (item: Purchase): Unit => item.unit ?? 'each';
export const detailsOf = ({ quantity, note, unit }: Purchase): Purchase => ({ quantity, note, ...(unit === 'kg' ? { unit } : {}) });
export const validQuantity = (quantity: number, unit: Unit) => Number.isFinite(quantity) && quantity <= MAX_QUANTITY && (
  unit === 'each' ? quantity >= 1 && Number.isInteger(quantity) : quantity >= .001 && Number(quantity.toFixed(3)) === quantity
);
export type Item = Purchase & { name: string };
export type History = { name: string; purchases: Purchase[]; latest?: Purchase };
export type List = { active: Item[]; history: History[] };

// The entered name identifies the item. Only edge spaces and equivalent Unicode
// encodings are ignored. The more permissive search key never defines identity.
export const nameKey = (name: string) => name.trim().normalize('NFC');
const searchKey = (name: string) => nameKey(name).normalize('NFD')
  .replace(/\p{M}/gu, '').toLocaleLowerCase('he').replace(/\s+/g, ' ');
export const nameMatches = (name: string, query: string) => searchKey(name).includes(searchKey(query));
export const newItem = (name: string): Item => ({ name: nameKey(name), quantity: 1, note: '' });

export function markBought(list: List, item: Item): List {
  const previous = list.history.find(entry => entry.name === item.name);
  return {
    active: list.active.filter(entry => entry.name !== item.name),
    history: [
      { name: item.name, purchases: [detailsOf(item), ...(previous?.purchases ?? [])].slice(0, 20) },
      ...list.history.filter(entry => entry.name !== item.name),
    ],
  };
}

// Old lists have only purchase records. Their first record is the latest purchase.
export function restoreItem(name: string, history?: History): Item {
  const item = newItem(name);
  const latest = history?.latest ?? history?.purchases[0];
  return latest ? { ...item, ...detailsOf(latest) } : item;
}

export function updateItem(list: List, item: Item): List {
  return {
    active: list.active.map(old => old.name === item.name ? item : old),
    // Keep edits for previously purchased items even if a later removal isn't a purchase.
    history: list.history.map(entry => entry.name === item.name ?
      { ...entry, latest: detailsOf(item) } : entry),
  };
}

const example: List = {
  active: [
    { name: 'עגבניות שרי', quantity: 1, note: 'סלסלה אחת' },
    { name: 'חלב', quantity: 2, note: '3% שומן' },
    { name: 'פסטה', quantity: 1, note: '' },
    { name: 'לחם מחמצת', quantity: 1, note: '' },
  ],
  history: [
    { name: 'בננות', purchases: [{ quantity: 5, note: 'לא בשלות מדי' }] },
    { name: 'ביצים', purchases: [{ quantity: 1, note: 'תריסר' }] },
    { name: 'שמן זית', purchases: [{ quantity: 1, note: '' }] },
  ],
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object');
function isPurchase(value: unknown): value is Purchase {
  if (!isRecord(value)) return false;
  return (value.unit === undefined || value.unit === 'each' || value.unit === 'kg') &&
    typeof value.quantity === 'number' && validQuantity(value.quantity, value.unit ?? 'each') &&
    typeof value.note === 'string' && value.note.length <= MAX_NOTE;
}
function isName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_NAME && nameKey(value) === value;
}
function isList(value: unknown): value is List {
  if (!isRecord(value)) return false;
  const { active, history } = value;
  return Array.isArray(active) && Array.isArray(history) &&
    active.every(item => isRecord(item) && isName(item.name) && isPurchase(item)) &&
    history.every(entry => isRecord(entry) && isName(entry.name) && Array.isArray(entry.purchases) && entry.purchases.every(isPurchase) && (entry.latest === undefined || isPurchase(entry.latest))) &&
    new Set(active.map(item => item.name)).size === active.length &&
    new Set(history.map(entry => entry.name)).size === history.length;
}

export function loadList(): { list: List; problem: boolean } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return { list: example, problem: false };
    const value: unknown = JSON.parse(raw);
    if (isList(value)) return { list: value, problem: false };
  } catch { /* Don't overwrite an inaccessible or unreadable list. */ }
  return { list: example, problem: true };
}
