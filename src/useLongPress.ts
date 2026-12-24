import { useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

const control = (target: EventTarget) => target instanceof Element && target.closest('[data-row-control]');

export function useLongPress(onPress: (pointerType: string) => void, enabled: (pointerType: string) => boolean) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const point = useRef<{ x: number; y: number; id: number } | null>(null);
  const clickBlock = useRef(false);
  function cancel() {
    clearTimeout(timer.current);
    point.current = null;
  }
  useEffect(() => cancel, []);
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0 || control(event.target)) return;
      cancel();
      clickBlock.current = false;
      if (!enabled(event.pointerType)) return;
      point.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
      const { pointerType } = event;
      timer.current = setTimeout(() => {
        clickBlock.current = true;
        onPress(pointerType);
      }, 550);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (point.current?.id === event.pointerId && Math.hypot(event.clientX - point.current.x, event.clientY - point.current.y) > 10) cancel();
    },
    onPointerUp: cancel, onPointerCancel: cancel, onPointerLeave: cancel,
    onContextMenu(event: MouseEvent<HTMLElement>) { if (point.current && !control(event.target)) event.preventDefault(); },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (clickBlock.current && !control(event.target) && event.detail > 0) {
        event.preventDefault(); event.stopPropagation(); clickBlock.current = false;
      }
    },
  };
}
