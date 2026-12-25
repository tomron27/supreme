import { useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import { traceGesture } from './data/gestureTrace';

const holdTime = 550;
const movementLimit = 10;

type Press = { id: number; x: number; y: number; started: number; moved: boolean };
const begin = (id: number, x: number, y: number): Press => ({ id, x, y, started: performance.now(), moved: false });
const moved = (press: Press, x: number, y: number) => press.moved || Math.hypot(x - press.x, y - press.y) > movementLimit;
const held = (press: Press) => performance.now() - press.started >= holdTime;

export function useSuggestionHold(onTap: () => void, onHold: () => void, onTouchState: (active: boolean) => void) {
  const node = useRef<HTMLLIElement>(null);
  const pointer = useRef<Press | null>(null);
  const suppressClick = useRef(false);
  const choose = useRef({ onTap, onHold, onTouchState });
  choose.current = { onTap, onHold, onTouchState };

  useEffect(() => {
    const option = node.current;
    if (!option) return;
    let press: Press | null = null;
    const clearPress = () => {
      const previous = press;
      press = null;
      if (previous) choose.current.onTouchState(false);
      return previous;
    };
    const start = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      if (!touch || event.touches.length !== 1) {
        clearPress();
        traceGesture('multiple-touches');
        return;
      }
      press = begin(touch.identifier, touch.clientX, touch.clientY);
      choose.current.onTouchState(true);
      traceGesture('tracked');
    };
    const move = (event: TouchEvent) => {
      const previous = press;
      if (!previous) return;
      const touch = Array.from(event.changedTouches).find(touch => touch.identifier === previous.id);
      if (!previous.moved && (event.touches.length !== 1 || !event.cancelable || (touch && moved(previous, touch.clientX, touch.clientY)))) {
        previous.moved = true;
        traceGesture('movement-rejected');
      }
    };
    const end = (event: TouchEvent) => {
      const previous = press;
      if (!previous) { traceGesture('no-matching-touch'); return; }
      const touch = Array.from(event.changedTouches).find(touch => touch.identifier === previous.id);
      if (!touch) { clearPress(); traceGesture('no-matching-touch'); return; }
      if (!event.cancelable) { clearPress(); traceGesture('end-not-cancelable'); return; }
      // Suppress the browser-generated click before the option disappears. The
      // entire touch gesture is handled here, without waiting for that click or
      // combining it with a pointer stream that the browser may cancel.
      event.preventDefault();
      clearPress();
      if (event.touches.length || moved(previous, touch.clientX, touch.clientY)) {
        if (!previous.moved) traceGesture('movement-rejected');
        return;
      }
      if (held(previous)) { traceGesture('hold'); choose.current.onHold(); }
      else { traceGesture('tap'); choose.current.onTap(); }
    };
    const cancel = () => { clearPress(); traceGesture('touch-canceled'); };
    option.addEventListener('touchstart', start, { passive: true });
    option.addEventListener('touchmove', move, { passive: true });
    option.addEventListener('touchend', end, { passive: false });
    option.addEventListener('touchcancel', cancel);
    return () => {
      option.removeEventListener('touchstart', start);
      option.removeEventListener('touchmove', move);
      option.removeEventListener('touchend', end);
      option.removeEventListener('touchcancel', cancel);
      clearPress();
    };
  }, []);

  return {
    ref: node,
    onPointerDown(event: PointerEvent<HTMLLIElement>) {
      if (event.pointerType === 'touch' || !event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      pointer.current = begin(event.pointerId, event.clientX, event.clientY);
    },
    onPointerMove(event: PointerEvent<HTMLLIElement>) {
      const previous = pointer.current;
      if (previous?.id === event.pointerId) previous.moved = moved(previous, event.clientX, event.clientY);
    },
    onPointerCancel(event: PointerEvent<HTMLLIElement>) {
      if (pointer.current?.id === event.pointerId) { pointer.current = null; suppressClick.current = true; }
    },
    onPointerLeave(event: PointerEvent<HTMLLIElement>) {
      if (pointer.current?.id === event.pointerId) { pointer.current = null; suppressClick.current = true; }
    },
    onPointerUp(event: PointerEvent<HTMLLIElement>) {
      const previous = pointer.current;
      if (previous?.id !== event.pointerId) return;
      pointer.current = null;
      if (moved(previous, event.clientX, event.clientY)) suppressClick.current = true;
      else if (held(previous)) {
        suppressClick.current = true;
        event.preventDefault();
        traceGesture('hold');
        choose.current.onHold();
      }
    },
    onContextMenu(event: MouseEvent<HTMLLIElement>) { event.preventDefault(); },
    onMouseDown(event: MouseEvent<HTMLLIElement>) { event.preventDefault(); },
    onClick(event: MouseEvent<HTMLLIElement>) {
      if (!suppressClick.current || event.detail === 0) { traceGesture('tap'); choose.current.onTap(); }
      suppressClick.current = false;
    },
  };
}
