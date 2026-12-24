import type { List } from '../model';

const he: List = {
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

const en: List = {
  active: [
    { name: 'Cherry tomatoes', quantity: 1, note: 'One basket' },
    { name: 'Milk', quantity: 2, note: '3% fat' },
    { name: 'Pasta', quantity: 1, note: '' },
    { name: 'Sourdough bread', quantity: 1, note: '' },
  ],
  history: [
    { name: 'Bananas', purchases: [{ quantity: 5, note: 'Not too ripe' }] },
    { name: 'Eggs', purchases: [{ quantity: 1, note: 'A dozen' }] },
    { name: 'Olive oil', purchases: [{ quantity: 1, note: '' }] },
  ],
};

export const demoLists = { he, en };
