import type { ReactNode } from 'react';
import type { Department } from './categoryDictionary';

const art: Record<Department, { ink: string; fill: string; shape: ReactNode }> = {
  produce:{ink:'#38734b',fill:'#ddf0d9',shape:<><path d="M6 11c-4-4 0-8 3-6 1-5 7-4 7 0 4-1 5 5 2 7-2 2-4 2-6 2s-4 0-6-3Z"/><path d="M9 14l-.8 6h4.4l1.5-6m-2.5 0 1-5m-4.2 1 2.5 3"/></>},
  bakery:{ink:'#96512c',fill:'#f7e3c3',shape:<><path d="M4 19C1 16 6 8 12 5c5-3 8-3 9 0 2 3-3 9-7 12-4 3-8 5-10 2Z"/><path d="m8 9 4 3m0-6 4 3m-11 4 3 3"/></>},
  dairy:{ink:'#3f6688',fill:'#e6f1ff',shape:<><path d="M7 3h9v4l3 4v10H5V11l2-4V3ZM7 7h9m-11 4h14m-7 0v10"/><path d="m12 11 4-4"/></>},
  meat:{ink:'#984839',fill:'#f9dfd2',shape:<><path d="M9 15c-1-2-1-4 1-7 3-4 7-5 10-2 2 2 0 7-3 9-3 3-6 3-8 0Zm0 0-3 3c-1-2-4-1-3 1-1 2 1 3 2 2 2 1 3-1 2-2l4-3"/></>},
  pantry:{ink:'#387869',fill:'#dceee5',shape:<><rect x="6" y="4" width="12" height="16" rx="2"/><path d="M6 8h12M6 16h12m-9-4h6"/></>},
  frozen:{ink:'#3b708e',fill:'#e6f6ff',shape:<path d="M12 3v18M4 7l16 10M4 17 20 7M9 5l3 3 3-3M9 19l3-3 3 3M4 11l4-1-1-4m13 7-4 1 1 4m-13-5 4 1-1 4m13-7-4-1 1-4"/>},
  snacks:{ink:'#925337',fill:'#f8e0b8',shape:<><path d="M20 12a4 4 0 0 1-4-4 4 4 0 0 1-4-4 8 8 0 1 0 8 8Z"/><path d="M8 10h.1m4 6h.1m-5-2h.1" strokeWidth="2.5"/></>},
  drinks:{ink:'#825347',fill:'#f6dfce',shape:<><path d="M4 9h14v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Zm14 1h2a2 2 0 0 1 0 4h-2M3 21h17M8 6V3m5 3V3"/></>},
  cleaning:{ink:'#86652e',fill:'#faeeb1',shape:<><rect x="3" y="8" width="18" height="11" rx="4"/><path d="M3 13h18m-11-2h.1m4 0h.1m3 0h.1m0-7h.1m3 1h.1"/></>},
  care:{ink:'#865b90',fill:'#f0e3f5',shape:<><path d="M9 4h6v4l3 3v8a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-8l3-3Zm0 4h6m-9 5h12m-6 2v3"/></>},
  baby:{ink:'#98648a',fill:'#f7e6ee',shape:<><path d="M10 7V5a2 2 0 0 1 4 0v2m-6 0h8v4l2 3v5a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-5l2-3ZM8 11h8m-7 4h3m-3 3h2"/></>},
  pets:{ink:'#755754',fill:'#efe0d8',shape:<><path d="M6 16c0-2 4-6 6-6s6 4 6 6c0 3-3 3-6 2-3 1-6 1-6-2Z"/><g fill="currentColor" stroke="none"><ellipse cx="4" cy="10" rx="1.5" ry="2"/><ellipse cx="8.5" cy="6" rx="1.5" ry="2"/><ellipse cx="15.5" cy="6" rx="1.5" ry="2"/><ellipse cx="20" cy="10" rx="1.5" ry="2"/></g></>},
  unknown:{ink:'#74817b',fill:'#edf0ec',shape:<><path d="M4 5h7l9 9-6 6-9-9Z"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/></>},
};

export function CategoryIcon({category}: {category: Department}) {
  const { ink, fill, shape } = art[category];
  return <svg viewBox="0 0 24 24" width="18" height="18" data-category={category} aria-hidden="true" focusable="false"
    color={ink} fill={fill} stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">{shape}</svg>;
}
