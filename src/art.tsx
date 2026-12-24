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
  filter: <path d="M4 5h16l-6 7v5l-4 2v-7Z"/>,
  sort: <path d="M4 7h16M7 12h10M10 17h4"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  local: <><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 17.5h2"/></>,
} satisfies Record<string, ReactNode>;

export function Icon({ name, size = 22 }: { name: keyof typeof symbols; size?: number }) {
  return <svg className={name === 'arrow' ? 'forward-icon' : undefined} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{symbols[name]}</svg>;
}

export function GroceryArt() {
  return <svg className="grocery-art" viewBox="0 0 255 176" aria-hidden="true">
    <path d="M27 143c-10-26 10-70 43-94 23-17 48-24 74-18 31 6 47 27 58 55 12 30 2 60-20 67-35 10-145 15-155-10Z" fill="#205747"/>
    <path d="M42 147h170" stroke="#6e9f77" strokeWidth="2" strokeLinecap="round" opacity=".5"/>
    <path d="M190 95c8-17 18-21 33-22-6 19-17 25-33 22Zm3-2c8-7 16-12 22-15M181 77c-5-15 1-27 8-34 9 14 7 25-8 34Zm2-2 6-22" fill="#9dc482" stroke="#9dc482" strokeWidth="2" strokeLinecap="round"/>
    <path d="M43 45v16m-8-8h16m174 65v12m-6-6h12" stroke="#f1c472" strokeWidth="2" strokeLinecap="round"/>
    <path d="M69 26v10m-5-5h10m86-9v8m-4-4h8" stroke="#9dc482" strokeWidth="2" strokeLinecap="round"/>
    <circle cx="31" cy="96" r="2" fill="#f1c472"/><circle cx="223" cy="48" r="2.25" fill="#f1c472"/>
    <path d="m129 83 16-37c3-7 9-9 16-6 6 2 8 8 5 15l-11 31Z" fill="#f1c472" stroke="#154337" strokeWidth="2"/>
    <path d="m151 51 8 5m-12 4 8 5m-12 5 8 5" stroke="#b26a3f" strokeWidth="2" strokeLinecap="round"/>
    <path d="M79 84V62l9-12h19l8 12v26Z" fill="#faf0d4" stroke="#154337" strokeWidth="2" strokeLinejoin="round"/>
    <path d="M88 50v-7h19v7m-8 13h15m-15 0v25m-20-26h20l8-12" fill="none" stroke="#154337" strokeWidth="2" strokeLinejoin="round"/>
    <path d="M120 88c-9-4-13-10-10-17 2-6 7-7 11-5 3-5 9-7 13-2 5 5 1 18-4 25Z" fill="#e69863" stroke="#154337" strokeWidth="2"/>
    <path d="M121 67c-2-6-1-11 4-14" fill="none" stroke="#154337" strokeWidth="2" strokeLinecap="round"/>
    <path d="M71 81h100l-11 45a12 12 0 0 1-11 9H94a12 12 0 0 1-11-9Z" fill="#efc272" stroke="#154337" strokeWidth="2.5"/>
    <rect x="65" y="77" width="112" height="11" rx="5.5" fill="#ffeed0" stroke="#154337" strokeWidth="2.5"/>
    <path d="m96 96 5 26m20-26v26m24-26-5 26" stroke="#996033" strokeWidth="3" strokeLinecap="round"/>
    <path d="M90 133h62" stroke="#fff0d1" strokeWidth="2" strokeLinecap="round"/>
  </svg>;
}
