// Opt-in, bounded, in memory only. Never collect event values, IDs, device
// metadata, item text, coordinates, or any account or list information.
type Step = 'tracked' | 'multiple-touches' | 'movement-rejected' | 'touch-canceled' |
  'no-matching-touch' | 'end-not-cancelable' | 'tap' | 'hold' | 'editor-busy';
type Target = 'option' | 'input' | 'add-button' | 'composer' | 'outside';
const events = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove',
  'touchend', 'touchcancel', 'contextmenu', 'click', 'focusout'] as const;
type NativeType = typeof events[number];
type Entry = { event: NativeType; target: Target; cancelable: boolean } | { step: Step };
let entries: Entry[] | undefined;
let removeListeners: (() => void) | undefined;
let live = false;
const record = (entry: Entry) => { if (live && entries && entries.length < 48) entries.push(entry); };
export const traceGesture = (step: Step) => record({ step });
export const hasGestureTrace = () => entries !== undefined;

function stop() { removeListeners?.(); removeListeners = undefined; live = false; }
export function discardGestureTrace() { stop(); entries = undefined; }
export function takeGestureTrace() {
  const result = JSON.stringify({ build: __SUPREME_BUILD__, trace: entries ?? [] }, null, 2);
  discardGestureTrace();
  return result;
}
export function startGestureTrace() {
  discardGestureTrace();
  entries = [];
  live = true;
  let touch = false;
  let pointer = false;
  let seenTouchMove = false;
  let seenPointerMove = false;
  const capture = (event: Event) => {
    const type = event.type as NativeType;
    const target = event.target instanceof Element ? event.target : null;
    const open = document.getElementById('item-matches') !== null;
    if (!open && !touch && !pointer) return;
    if (type === 'pointerdown') { pointer = true; seenPointerMove = false; }
    if (type === 'touchstart') { touch = true; seenTouchMove = false; }
    if (type === 'touchmove') { if (!touch || seenTouchMove) return; seenTouchMove = true; }
    if (type === 'pointermove') { if (!pointer || seenPointerMove) return; seenPointerMove = true; }
    if (type === 'touchend' || type === 'touchcancel') touch = false;
    if (type === 'pointerup' || type === 'pointercancel') pointer = false;
    if (type === 'focusout' && !target?.closest('.composer')) return;
    const area = target?.closest('.choices [role="option"]') ? 'option' : target?.closest('#item-entry') ? 'input' :
      target?.closest('.add-button') ? 'add-button' : target?.closest('.composer') ? 'composer' : 'outside';
    record({ event: type, target: area, cancelable: event.cancelable });
  };
  for (const type of events) document.addEventListener(type, capture, { capture: true, passive: true });
  const expires = window.setTimeout(stop, 120_000);
  window.addEventListener('pagehide', discardGestureTrace, { once: true });
  removeListeners = () => {
    for (const type of events) document.removeEventListener(type, capture, true);
    window.removeEventListener('pagehide', discardGestureTrace);
    window.clearTimeout(expires);
  };
}
