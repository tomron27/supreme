import { useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

const holdTime = 550;
const movementLimit = 10;

type Press = { id: number; x: number; y: number; started: number; moved: boolean; touch: boolean };

// Commit on release, so a swipe can cancel and the release cannot hit a control
// on the newly opened editor. Short taps keep the existing click behavior.
export function useSuggestionHold(onTap: () => void, onHold: () => void) {
  const node = useRef<HTMLLIElement>(null);
  const press = useRef<Press | null>(null);
  const suppressClick = useRef(false);
  const hold = useRef(onHold);
  hold.current = onHold;

  const finish = (previous: Press, x: number, y: number, prevent: () => void) => {
    press.current = null;
    const moved = previous.moved || Math.hypot(x - previous.x, y - previous.y) > movementLimit;
    if (!moved && performance.now() - previous.started < holdTime) return;
    suppressClick.current = true;
    prevent();
    if (!moved) hold.current();
  };
  useEffect(() => {
    const option = node.current;
    if (!option) return;
    const ended = (event: TouchEvent) => {
      const previous = press.current;
      const touch = event.changedTouches[0];
      if (!previous?.touch || !touch) return;
      // Cancel the native touch-generated click before removing the suggestion.
      // Otherwise Android can send that click to a control newly under the finger.
      finish(previous, touch.clientX, touch.clientY, () => { if (event.cancelable) event.preventDefault(); });
    };
    option.addEventListener('touchend', ended, { passive: false });
    return () => option.removeEventListener('touchend', ended);
  }, []);

  return {
    ref: node,
    onPointerDown(event: PointerEvent<HTMLLIElement>) {
      suppressClick.current = false;
      if (!event.isPrimary || event.button !== 0) { press.current = null; return; }
      press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, started: performance.now(), moved: false, touch: event.pointerType === 'touch' };
    },
    onPointerMove(event: PointerEvent<HTMLLIElement>) {
      const previous = press.current;
      if (previous?.id === event.pointerId && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) > movementLimit) previous.moved = true;
    },
    onPointerCancel(event: PointerEvent<HTMLLIElement>) {
      if (press.current?.id === event.pointerId) { press.current = null; suppressClick.current = true; }
    },
    onPointerLeave(event: PointerEvent<HTMLLIElement>) {
      if (press.current?.id === event.pointerId && event.pointerType !== 'touch') { press.current = null; suppressClick.current = true; }
    },
    onPointerUp(event: PointerEvent<HTMLLIElement>) {
      const previous = press.current;
      if (previous?.id !== event.pointerId || previous.touch) return;
      finish(previous, event.clientX, event.clientY, () => event.preventDefault());
    },
    onContextMenu(event: MouseEvent<HTMLLIElement>) {
      if (press.current || suppressClick.current) event.preventDefault();
    },
    onMouseDown(event: MouseEvent<HTMLLIElement>) { event.preventDefault(); },
    onClick(event: MouseEvent<HTMLLIElement>) {
      if (!suppressClick.current || event.detail === 0) onTap();
      suppressClick.current = false;
    },
  };
}
