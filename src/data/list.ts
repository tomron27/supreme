import { detailsOf, markBought, restoreItem, unitOf } from '../model';
import type { History, Item, List, Purchase, Unit } from '../model';
import { applyItemPatch } from './itemEdit';
import type { ItemPatch } from './itemEdit';

export type VisibleItem = Item & { generation?: string };
export type HabitCadence = 'week' | 'biweek' | 'month';
export type VisibleHistory = History & { generation?: string; habit?: HabitCadence | null };
export type VisibleList = { active: VisibleItem[]; history: VisibleHistory[] };
export type Scope = 'active' | 'history';

export type Action =
  | { kind: 'add'; name: string }
  | { kind: 'buy'; name: string; expected?: string }
  | { kind: 'move'; name: string; expected?: string; before: string | null; beforeExpected?: string }
  | { kind: 'move_slots'; name: string; expected?: string; before: string | null; cohort: { name: string; generation?: string }[] }
  | { kind: 'remove'; name: string; id: string; expected?: string }
  | { kind: 'edit' | 'delete'; name: string; expected?: string; scope: Scope; patch?: ItemPatch; replaceBoughtGeneration?: string | null }
  | { kind: 'undo'; name: string; removal: string; item: Item; position: number };

// Keep one order for visible and temporarily parked names. Removing from the
// active view never orders history, and a legacy local list gets known names only.
function localOrder(list: List) {
  return [...new Set([...(list.manualOrder ?? []), ...list.active.map(item => item.name), ...list.history.map(row => row.name)])];
}

function withOrder(list: List, order: string[]): List {
  const active = new Map(list.active.map(item => [item.name, item]));
  return { ...list, manualOrder: order, active: order.flatMap(name => { const item = active.get(name); return item ? [item] : []; }) };
}

export function reduceLocal(list: List, action: Action): List {
  const existing = list.active.find(item => item.name === action.name);
  const past = list.history.find(item => item.name === action.name);
  const order = localOrder(list);
  switch (action.kind) {
    case 'add': {
      if (existing) return list;
      const next = past ? order : [action.name, ...order.filter(name => name !== action.name)];
      return withOrder({ ...list, active: [...list.active, restoreItem(action.name, past)] }, next);
    }
    case 'move':
      return existing && (action.before === null || list.active.some(row => row.name === action.before)) ?
        withOrder(list, placeBefore(order.map(name => ({ name })), existing, action.before).map(row => row.name)) : list;
    case 'move_slots': {
      const next = reorderSlots(order.map(name => ({name})), action, list.active);
      return next ? withOrder(list,next.map(row=>row.name)) : list;
    }
    case 'buy': return existing ? withOrder(markBought(list, existing), order) : list;
    case 'edit': {
      const source = action.scope === 'active' ? existing : past && !existing ? restoreItem(past.name, past) : undefined;
      const details = source && action.patch ? applyItemPatch(source, action.patch) : undefined;
      const target = details?.name !== action.name ? list.history.find(item => item.name === details?.name) : undefined;
      if (action.replaceBoughtGeneration !== undefined && !target) return list;
      if (!details || (action.scope === 'active' ? !existing : existing || !past) ||
          (details.name !== action.name && (list.active.some(item => item.name === details.name) || (target && action.replaceBoughtGeneration === undefined)))) return list;
      const nextOrder = details.name === action.name ? order : order.filter(name => name !== details.name).map(name => name === action.name ? details.name : name);
      return withOrder({
        active: list.active.map(item => item.name === action.name ? details : item),
        history: list.history.filter(entry => entry !== target).map(entry => entry.name === action.name ? { ...entry, name: details.name, latest: detailsOf(details) } : entry),
      }, nextOrder);
    }
    case 'delete': {
      if (action.scope === 'active' ? !existing : existing || !past) return list;
      return withOrder({ active: list.active.filter(item => item.name !== action.name), history: list.history.filter(entry => entry.name !== action.name) }, order.filter(name => name !== action.name));
    }
    case 'remove': return existing ? { ...list, manualOrder: order, active: list.active.filter(item => item.name !== action.name) } : list;
    case 'undo': {
      if (existing) return list;
      if (!order.includes(action.name)) order.splice(action.position, 0, action.name);
      return withOrder({ ...list, active: [...list.active, action.item] }, order);
    }
  }
}

function placeBefore<T extends { name: string }>(ordered: T[], item: T, before: string | null) {
  if (before === item.name || (before !== null && !ordered.some(row => row.name === before))) return ordered;
  const next = ordered.filter(row => row.name !== item.name);
  const position = before === null ? next.length : next.findIndex(row => row.name === before);
  next.splice(position, 0, item);
  return next;
}
type SlotMove = {name:string;before?:string|null;cohort?:{name:string;generation?:string}[]};
function reorderSlots<T extends {name:string}>(ordered:T[], move:SlotMove, active:{name:string;generation?:string}[]): T[] | undefined {
  const specs = move.cohort ?? [];
  const names = new Set(specs.map(row=>row.name));
  if (specs.length < 2 || names.size !== specs.length || !names.has(move.name) || move.before === move.name || (move.before != null && !names.has(move.before))) return;
  const rows = ordered.filter(row=>names.has(row.name));
  const current = new Map(active.map(row=>[row.name,row.generation]));
  if (rows.length !== specs.length || rows.some((row,index)=>row.name !== specs[index].name || !current.has(row.name) || current.get(row.name) !== specs[index].generation)) return;
  const next = placeBefore(rows,rows.find(row=>row.name===move.name)!,move.before??null);
  if (next.every((row,index)=>row===rows[index])) return;
  let i=0;
  return ordered.map(row=>names.has(row.name)?next[i++]:row);
}
const DAY = 86400000;
// A record without stamps is treated as old rather than fresh.
const OLD = 365 * DAY;

const stampTimes = (item: { purchases: Purchase[] }) => (item.purchases ?? [])
  .map(purchase => (purchase.boughtAt ? Date.parse(purchase.boughtAt) : NaN))
  .filter(time => Number.isFinite(time))
  .sort((a, b) => a - b);

const medianGap = (times: number[]) => {
  const gaps = times.slice(1).map((time, index) => time - times[index]).filter(gap => gap > 0);
  if (!gaps.length) return 0;
  const sorted = [...gaps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const cadenceOf = (median: number): HabitCadence => median <= 10 * DAY ? 'week' : median <= 21 * DAY ? 'biweek' : 'month';

// How much an item deserves to rise in the bought list.
//
// First phase: two or more add-order cycles, damped by time so a seasonal item
// does not sit on top all year. Second phase, once three purchases carry a
// timestamp: the median gap between orders is the rhythm, and an item rises only
// when the time since its last order is longer than that rhythm. A one-off, and
// something bought yesterday, stay where the plain date order puts them.
export function historySignal(item: { purchases: Purchase[] }, now = Date.now()): { score: number; cadence: HabitCadence | null } {
  const cycles = item.purchases?.length ?? 0;
  const times = stampTimes(item);
  if (times.length >= 3) {
    const median = medianGap(times);
    if (!(median > 0)) return { score: 0, cadence: null };
    const maturity = (now - times[times.length - 1]) / median;
    return maturity > 1 ? { score: 1 + maturity, cadence: cadenceOf(median) } : { score: 0, cadence: null };
  }
  if (cycles < 2) return { score: 0, cadence: null };
  const since = times.length ? now - times[times.length - 1] : OLD;
  const days = Math.max(0, since) / DAY;
  return { score: cycles * Math.pow(0.5, days / 30), cadence: null };
}

const byHistoryOrder = (now: number) => (a: RecordItem, b: RecordItem) => {
  const signalA = historySignal(a, now);
  const signalB = historySignal(b, now);
  if (signalA.score !== signalB.score) return signalB.score - signalA.score;
  return b.lastBought! - a.lastBought!;
};

const byRank = (a: RecordItem, b: RecordItem) => b.rank - a.rank;

export type RecordItem = Item & {
  unit: Unit; active: boolean; removed: boolean; generation: string; rank: number; lastBought: number | null; historyRank?: number | null; purchases: Purchase[];
};
export type Snapshot = { id: string; revision: number; items: RecordItem[] };
export type Operation = {
  id: string; kind: Action['kind'] | 'edit_history' | 'delete_history' | 'move_history'; name: string; generation: string | null;
  patch?: ItemPatch; details?: Purchase; newName?: string; cohort?: {name:string;generation?:string}[]; before?: string | null; beforeGeneration?: string | null; replaceBoughtGeneration?: string;
};

export function toOperation(snapshot: Snapshot, action: Action): Operation | undefined {
  const item = snapshot.items.find(entry => entry.name === action.name);
  if (action.kind === 'add') {
    if (item?.active) return;
  } else if (action.kind === 'undo') {
    if (!item?.removed || item.generation !== action.removal) return;
  } else if ('scope' in action && action.scope === 'history') {
    if (!item || item.active || item.lastBought === null || (action.expected !== undefined && item.generation !== action.expected)) return;
  } else if (!item?.active || (action.expected !== undefined && item.generation !== action.expected)) return;
  const replacement = 'replaceBoughtGeneration' in action ? action.replaceBoughtGeneration : undefined;
  if (replacement !== undefined && (action.kind !== 'edit' || !replacement || !action.patch?.name || action.patch.name === action.name ||
      !snapshot.items.some(target => target.name === action.patch!.name && !target.active && target.lastBought !== null && target.generation === replacement))) return;
  const anchor = action.kind === 'move' && action.before !== null ? snapshot.items.find(row => row.name === action.before && row.active) : undefined;
  if (action.kind === 'move' && (action.before === action.name || (action.before !== null && (!anchor ||
      (action.beforeExpected !== undefined && anchor.generation !== action.beforeExpected))))) return;
  if (action.kind === 'move_slots' && !reorderSlots(snapshot.items.slice().sort(byRank),action,snapshot.items.filter(row=>row.active))) return;
  const kind = 'scope' in action && action.scope === 'history' ? (`${action.kind}_history` as const) : action.kind;
  return {
    id: action.kind === 'remove' ? action.id : crypto.randomUUID(),
    kind, name: action.name, generation: item?.generation ?? null,
    ...(replacement ? { replaceBoughtGeneration: replacement } : {}),
    ...(action.kind === 'move_slots' ? {before:action.before,cohort:action.cohort} : {}),
    ...(action.kind === 'move' ? { before: action.before, beforeGeneration: anchor?.generation ?? null } : {}),
    ...(action.kind === 'edit' && action.patch ? { patch: action.patch } : {}),
  };
}

// Pure optimistic mirror of the DB operation. Server revision remains authoritative.
export function project(snapshot: Snapshot, operation: Operation): Snapshot {
  const item = snapshot.items.find(entry => entry.name === operation.name);
  const { kind, generation, id } = operation;
  const revision = snapshot.revision + 1;
  let next: RecordItem;
  let discard = [operation.name];
  if (kind === 'add') {
    if (item?.active || (item?.generation ?? null) !== generation) return snapshot;
    next = {
      name: operation.name, quantity: 1, note: '', unit: 'each', purchases: [], lastBought: null,
      ...item, ...(item?.lastBought ? {} : { quantity: 1, note: '', unit: 'each' }),
      active: true, removed: false, generation: id, rank: item?.lastBought != null ? item.rank : snapshot.items.reduce((max, row) => Math.max(max, row.rank), 0) + 1,
    };
  } else {
    if (!item || item.generation !== generation || kind === 'move_history') return snapshot;
    if (kind === 'move_slots') {
      const next=reorderSlots(snapshot.items.slice().sort(byRank),operation,snapshot.items.filter(row=>row.active));
      if (!next) return snapshot;
      const max = Math.max(...snapshot.items.map(row=>row.rank));
      return { ...snapshot, revision, items: next.map((row,index)=>({...row,rank:max+next.length-index})) };
    }
    if (kind === 'move') {
      const ordered = snapshot.items.slice().sort(byRank);
      const before = operation.before ?? null;
      if (!item.active || before === item.name || (before !== null && !ordered.some(row => row.name === before && row.active && row.generation === operation.beforeGeneration))) return snapshot;
      const next = placeBefore(ordered, item, before);
      const max = snapshot.items.length ? snapshot.items.reduce((rank, row) => Math.max(rank, row.rank), -Infinity) : 0;
      const ranks = new Map(next.map((row, index) => [row.name, max + next.length - index]));
      return { ...snapshot, revision, items: snapshot.items.map(row => ({ ...row, rank: ranks.get(row.name)! })) };
    } else if (kind === 'undo') {
      if (!item.removed) return snapshot;
      next = { ...item, active: true, removed: false, generation: id };
    } else if (kind === 'edit' || kind === 'edit_history' || kind === 'delete' || kind === 'delete_history') {
      const historical = kind.endsWith('_history');
      if (historical ? item.active || item.lastBought === null : !item.active) return snapshot;
      if (kind === 'delete' || kind === 'delete_history') {
        return { ...snapshot, revision, items: snapshot.items.filter(entry => entry.name !== operation.name) };
      }
      // Old persisted outbox entries still deserialize with their full payload.
      const details = operation.patch ? applyItemPatch(item, operation.patch) : operation.details && {
        ...operation.details, name: operation.newName ?? item.name,
      };
      if (!details) return snapshot;
      const { name } = details;
      if (name !== item.name) {
        const collision = snapshot.items.find(entry => entry.name === name);
        if (operation.replaceBoughtGeneration ? (!collision || collision.active || collision.lastBought === null ||
          collision.generation !== operation.replaceBoughtGeneration || (operation.patch?.boughtBefore && (
            collision.note !== operation.patch.boughtBefore.note || collision.quantity !== operation.patch.boughtBefore.quantity ||
            unitOf(collision) !== operation.patch.boughtBefore.unit))) : (collision && (collision.active || collision.lastBought !== null))) return snapshot;
        discard = [item.name, name];
      }
      next = { ...item, ...details, unit: unitOf(details), name, generation: name === item.name ? item.generation : id };
    } else {
      if (!item.active) return snapshot;
      if (kind === 'remove') next = { ...item, active: false, removed: true, generation: id };
      else if (kind === 'buy') next = {
        ...item, active: false, generation: id, lastBought: revision, historyRank: null,
        purchases: [detailsOf(item), ...item.purchases].slice(0, 20),
      };
      else return snapshot;
    }
  }
  return { ...snapshot, revision, items: [...snapshot.items.filter(entry => !discard.includes(entry.name)), next] };
}

export function toList(snapshot: Snapshot): VisibleList {
  return {
    active: snapshot.items.filter(item => item.active).sort(byRank)
      .map(item => ({ name: item.name, generation: item.generation, ...detailsOf(item) })),
    history: (() => {
      const now = Date.now();
      return snapshot.items.filter(item => item.lastBought !== null).sort(byHistoryOrder(now))
        .map(item => ({ name: item.name, purchases: item.purchases, latest: detailsOf(item), generation: item.generation,
          habit: historySignal(item, now).cadence }));
    })(),
  };
}
