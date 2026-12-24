import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, RefObject } from 'react';
import type { VisibleItem } from './data/list';

type Drag = { pointer: number; item: VisibleItem; startX: number; startY: number; x: number; y: number; dragging: boolean };

export function useListReorder(items: VisibleItem[], onMove: (item: VisibleItem, before: VisibleItem | null) => void, enabled: boolean, listElement: RefObject<HTMLUListElement | null>, groupOf?: (item: VisibleItem) => string) {
  const active = useRef<Drag | null>(null);
  const frame = useRef<number | undefined>(undefined);
  const latest = useRef({ items, onMove, enabled, groupOf });
  latest.current = { items, onMove, enabled, groupOf };
  const [preview, setPreview] = useState<{ name: string; before: string | null; after?: string } | null>(null);
  useEffect(() => () => { if (frame.current !== undefined) cancelAnimationFrame(frame.current); }, []);

  useEffect(() => {
    if (enabled) return;
    active.current = null;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    setPreview(null);
  }, [enabled]);

  const peers = (item: VisibleItem) => {
    const { items, groupOf } = latest.current;
    return groupOf ? items.filter(row => groupOf(row) === groupOf(item)) : items;
  };
  function findTarget(drag: Drag): { before: VisibleItem | null; after?: string } | null {
    const hit = document.elementFromPoint(drag.x, drag.y);
    const list = listElement.current;
    if (!list || !hit) return null;
    const rows = peers(drag.item).filter(row => row.name !== drag.item.name);
    const row = hit.closest<HTMLElement>('li[data-sort-item]');
    if (row && list.contains(row)) {
      const index = rows.findIndex(item => item.name === row.dataset.sortItem);
      if (index < 0) return null;
      const bounds = row.getBoundingClientRect();
      const before = rows[index + (drag.y > bounds.top + bounds.height / 2 ? 1 : 0)] ?? null;
      return { before, after: !before && latest.current.groupOf ? rows[index].name : undefined };
    }
    if (latest.current.groupOf) return null;
    const bounds = list.getBoundingClientRect();
    if (drag.x < bounds.left || drag.x > bounds.right) return null;
    if (drag.y < bounds.top && bounds.top - drag.y < 40) return { before: rows[0] ?? null };
    if (drag.y >= bounds.bottom && drag.y - bounds.bottom < 48) return { before: null };
    return null;
  }
  function updatePreview(drag: Drag) {
    const target = findTarget(drag);
    setPreview(old => {
      const next = target ? { name: drag.item.name, before: target.before?.name ?? null, after: target.after } : null;
      return old?.name === next?.name && old?.before === next?.before && old?.after === next?.after ? old : next;
    });
  }
  function scrollFrame() {
    const drag = active.current;
    if (!drag?.dragging) { frame.current = undefined; return; }
    const edge = 64;
    const movement = drag.y < edge ? -Math.ceil((edge - drag.y) / 5) :
      drag.y > innerHeight - edge ? Math.ceil((drag.y - innerHeight + edge) / 5) : 0;
    if (movement) { window.scrollBy(0, movement); updatePreview(drag); }
    frame.current = requestAnimationFrame(scrollFrame);
  }
  function finish(event: PointerEvent<HTMLButtonElement>, cancel: boolean) {
    const drag = active.current;
    if (drag?.pointer !== event.pointerId) return;
    active.current = null;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    setPreview(null);
    if (!latest.current.enabled || cancel || !drag.dragging) return;
    drag.x = event.clientX; drag.y = event.clientY;
    const result = findTarget(drag);
    if (!result) return;
    const rows = peers(drag.item);
    const index = rows.findIndex(item => item.name === drag.item.name);
    if (index >= 0 && (rows[index + 1]?.name ?? null) !== (result.before?.name ?? null)) latest.current.onMove(drag.item, result.before);
  }
  return {
    preview,
    handle(item: VisibleItem) {
      return {
        onPointerDown(event: PointerEvent<HTMLButtonElement>) {
          if (!latest.current.enabled || !event.isPrimary || event.button !== 0 || active.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          active.current = { pointer: event.pointerId, item, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, dragging: false };
        },
        onPointerMove(event: PointerEvent<HTMLButtonElement>) {
          const drag = active.current;
          if (drag?.pointer !== event.pointerId) return;
          drag.x = event.clientX; drag.y = event.clientY;
          if (!drag.dragging && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 7) {
            drag.dragging = true;
            frame.current = requestAnimationFrame(scrollFrame);
          }
          if (drag.dragging) updatePreview(drag);
        },
        onPointerUp: (event: PointerEvent<HTMLButtonElement>) => finish(event, false),
        onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => finish(event, true),
        onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => finish(event, true),
        onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
          if (!latest.current.enabled || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const current = peers(item);
          const index = current.findIndex(row => row.name === item.name);
          if (index < 0) return;
          if (event.key === 'ArrowUp' && index > 0) latest.current.onMove(item, current[index - 1]);
          if (event.key === 'ArrowDown' && index < current.length - 1) latest.current.onMove(item, current[index + 2] ?? null);
          if (event.key === 'Home' && index > 0) latest.current.onMove(item, current[0]);
          if (event.key === 'End' && index < current.length - 1) latest.current.onMove(item, null);
        },
        onContextMenu(event: { preventDefault: () => void }) { event.preventDefault(); },
      };
    },
  };
}
