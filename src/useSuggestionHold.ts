import { useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

const holdTime = 550;
const movementLimit = 10;

type Press = { id: number; x: number; y: number; started: number; moved: boolean };

// Commit on release, so a swipe can cancel and the release cannot hit a control
// on the newly opened editor. Short taps keep the existing click behavior.
export function useSuggestionHold(onTap: () => void, onHold: () => void) {
  const press = useRef<Press | null>(null);
  const suppressClick = useRef(false);
  return {
    onPointerDown(event: PointerEvent<HTMLLIElement>) {
      suppressClick.current = false;
      if (!event.isPrimary || event.button !== 0) { press.current = null; return; }
      press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, started: performance.now(), moved: false };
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
      if (previous?.id !== event.pointerId) return;
      press.current = null;
      if (previous.moved || Math.hypot(event.clientX - previous.x, event.clientY - previous.y) > movementLimit) {
        suppressClick.current = true;
        return;
      }
      if (performance.now() - previous.started < holdTime) return;
      suppressClick.current = true;
      event.preventDefault();
      onHold();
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
