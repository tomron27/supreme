import type { ReactNode } from 'react';

const symbols = {
  plus: <path d="M12 5v14M5 12h14"/>,
  minus: <path d="M5 12h14"/>,
  check: <path d="m5 12 4 4L19 6"/>,
  edit: <><path d="m14.5 6.5 3 3M4 20l4-.8 11-11a2.1 2.1 0 0 0-3-3l-11 11L4 20Z"/></>,
  history: <><path d="M4 12a8 8 0 1 1 2.5 5.8M4 12V6m0 6h6m2-3v4l2.5 1.5"/></>,
  arrow: <path d="M18 12H6m5-5-5 5 5 5"/>,
  back: <path d="M19 12H5m6-6-6 6 6 6"/>,
  chevron: <path d="m6 9 6 6 6-6"/>,
  basket: <><path d="M3 10h18l-2 8.2a1 1 0 0 1-1 .8H6a1 1 0 0 1-1-.8L3 10ZM7 10l3-5m7 5-3-5m-4.4 9 1.6 1.6 3.2-3.2"/></>,
  more: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  link: <path d="M10 13a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5m2.2 4.7a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>,
  export: <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4"/>,
  newList: <path d="M4 5h9M4 10h9M4 15h6m7-5v8m-4-4h8"/>,
  trash: <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>,
  filter: <path d="M4 5h16l-6 7v5l-4 2v-7Z"/>,
  sort: <path d="M4 7h16M7 12h10M10 17h4"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  local: <><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 17.5h2"/></>,
} satisfies Record<string, ReactNode>;

export function Icon({ name, size = 22 }: { name: keyof typeof symbols; size?: number }) {
  return <svg className={name === 'arrow' ? 'forward-icon' : undefined} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{symbols[name]}</svg>;
}
