import { detailsOf, markBought, restoreItem, unitOf } from '../model';
import type { History, Item, List, Purchase, Unit } from '../model';

export type VisibleItem = Item & { generation?: string };
export type VisibleHistory = History & { generation?: string };
export type VisibleList = { active: VisibleItem[]; history: VisibleHistory[] };
export type Scope = 'active' | 'history';

export type Action =
  | { kind: 'add'; name: string }
  | { kind: 'buy'; name: string; expected?: string }
  | { kind: 'remove'; name: string; id: string; expected?: string }
  | { kind: 'edit' | 'delete'; name: string; expected?: string; scope: Scope; details?: Item }
  | { kind: 'undo'; name: string; removal: string; item: Item; position: number };

export function reduceLocal(list: List, action: Action): List {
  const existing = list.active.find(item => item.name === action.name);
  const past = list.history.find(item => item.name === action.name);
  switch (action.kind) {
    case 'add': return existing ? list : { ...list, active: [restoreItem(action.name, past), ...list.active] };
    case 'buy': return existing ? markBought(list, existing) : list;
    case 'remove': return existing ? { ...list, active: list.active.filter(item => item.name !== action.name) } : list;
    case 'edit': {
      const details = action.details;
      if (!details || (action.scope === 'active' ? !existing : existing || !past) ||
          (details.name !== action.name && (list.active.some(item => item.name === details.name) || list.history.some(item => item.name === details.name)))) return list;
      return {
        active: list.active.map(item => item.name === action.name ? details : item),
        history: list.history.map(item => item.name === action.name ? { ...item, name: details.name, latest: detailsOf(details) } : item),
      };
    }
    case 'delete': {
      if (action.scope === 'active' ? !existing : existing || !past) return list;
      return { active: list.active.filter(item => item.name !== action.name), history: list.history.filter(item => item.name !== action.name) };
    }
    case 'undo': {
      if (existing) return list;
      const active = list.active.slice();
      active.splice(action.position, 0, action.item);
      return { ...list, active };
    }
  }
}

export type RecordItem = Item & {
  unit: Unit; active: boolean; removed: boolean; generation: string; rank: number; lastBought: number | null; purchases: Purchase[];
};
export type Snapshot = { id: string; revision: number; items: RecordItem[] };
export type Operation = {
  id: string; kind: Action['kind'] | 'edit_history' | 'delete_history'; name: string; generation: string | null;
  details?: Purchase; newName?: string;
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
  const kind = 'scope' in action && action.scope === 'history' ? (`${action.kind}_history` as const) : action.kind;
  return {
    id: action.kind === 'remove' ? action.id : crypto.randomUUID(),
    kind, name: action.name, generation: item?.generation ?? null,
    ...('details' in action && action.details ? { details: detailsOf(action.details), newName: action.details.name } : {}),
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
      active: true, removed: false, generation: id, rank: revision,
    };
  } else {
    if (!item || item.generation !== generation) return snapshot;
    if (kind === 'undo') {
      if (!item.removed) return snapshot;
      next = { ...item, active: true, removed: false, generation: id };
    } else if (kind === 'edit' || kind === 'edit_history' || kind === 'delete' || kind === 'delete_history') {
      const historical = kind.endsWith('_history');
      if (historical ? item.active || item.lastBought === null : !item.active) return snapshot;
      if (kind === 'delete' || kind === 'delete_history') {
        return { ...snapshot, revision, items: snapshot.items.filter(entry => entry.name !== operation.name) };
      }
      if (!operation.details) return snapshot;
      const name = operation.newName ?? item.name;
      if (name !== item.name) {
        const collision = snapshot.items.find(entry => entry.name === name);
        if (collision && (collision.active || collision.lastBought !== null)) return snapshot;
        discard = [item.name, name];
      }
      next = { ...item, ...operation.details, unit: unitOf(operation.details), name, generation: name === item.name ? item.generation : id };
    } else {
      if (!item.active) return snapshot;
      if (kind === 'remove') next = { ...item, active: false, removed: true, generation: id };
      else if (kind === 'buy') next = {
        ...item, active: false, generation: id, lastBought: revision,
        purchases: [detailsOf(item), ...item.purchases].slice(0, 20),
      };
      else return snapshot;
    }
  }
  return { ...snapshot, revision, items: [...snapshot.items.filter(entry => !discard.includes(entry.name)), next] };
}

export function toList(snapshot: Snapshot): VisibleList {
  return {
    active: snapshot.items.filter(item => item.active).sort((a, b) => b.rank - a.rank)
      .map(item => ({ name: item.name, generation: item.generation, ...detailsOf(item) })),
    history: snapshot.items.filter(item => item.lastBought !== null).sort((a, b) => b.lastBought! - a.lastBought!)
      .map(item => ({ name: item.name, purchases: item.purchases, latest: detailsOf(item), generation: item.generation })),
  };
}
