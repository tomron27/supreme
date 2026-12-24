import { markBought, restoreItem, updateItem } from '../model';
import type { Item, List, Purchase } from '../model';

export type VisibleItem = Item & { generation?: string };
export type VisibleList = Omit<List, 'active'> & { active: VisibleItem[] };

export type Action =
  | { kind: 'add'; name: string }
  | { kind: 'buy'; name: string; expected?: string }
  | { kind: 'remove'; name: string; id: string; expected?: string }
  | { kind: 'edit'; name: string; details: Purchase; expected?: string }
  | { kind: 'undo'; name: string; removal: string; item: Item; position: number };

export function reduceLocal(list: List, action: Action): List {
  const existing = list.active.find(item => item.name === action.name);
  switch (action.kind) {
    case 'add': return existing ? list : {
      ...list, active: [restoreItem(action.name, list.history.find(item => item.name === action.name)), ...list.active],
    };
    case 'buy': return existing ? markBought(list, existing) : list;
    case 'remove': return existing ? { ...list, active: list.active.filter(item => item.name !== action.name) } : list;
    case 'edit': return existing ? updateItem(list, { name: action.name, ...action.details }) : list;
    case 'undo': {
      if (existing) return list;
      const active = list.active.slice();
      active.splice(action.position, 0, action.item);
      return { ...list, active };
    }
  }
}

export type RecordItem = Item & {
  active: boolean; removed: boolean; generation: string; rank: number; lastBought: number | null; purchases: Purchase[];
};
export type Snapshot = { id: string; revision: number; items: RecordItem[] };
export type Operation = {
  id: string; kind: Action['kind']; name: string; generation: string | null; details?: Purchase;
};

export function toOperation(snapshot: Snapshot, action: Action): Operation | undefined {
  const item = snapshot.items.find(entry => entry.name === action.name);
  if (action.kind === 'add') {
    if (item?.active) return;
  } else if (action.kind === 'undo') {
    if (!item?.removed || item.generation !== action.removal) return;
  } else if (!item?.active || (action.expected !== undefined && item.generation !== action.expected)) return;
  return {
    id: action.kind === 'remove' ? action.id : crypto.randomUUID(),
    kind: action.kind, name: action.name, generation: item?.generation ?? null,
    ...(action.kind === 'edit' ? { details: action.details } : {}),
  };
}

// Pure optimistic mirror of the DB operation. Server revision remains authoritative.
export function project(snapshot: Snapshot, operation: Operation): Snapshot {
  const item = snapshot.items.find(entry => entry.name === operation.name);
  const { kind, generation, id } = operation;
  const revision = snapshot.revision + 1;
  let next: RecordItem;
  if (kind === 'add') {
    if (item?.active || (item?.generation ?? null) !== generation) return snapshot;
    next = {
      name: operation.name, quantity: 1, note: '', purchases: [], lastBought: null,
      ...item, ...(item?.lastBought ? {} : { quantity: 1, note: '' }),
      active: true, removed: false, generation: id, rank: revision,
    };
  } else {
    if (!item || item.generation !== generation) return snapshot;
    if (kind === 'undo') {
      if (!item.removed) return snapshot;
      next = { ...item, active: true, removed: false, generation: id };
    } else {
      if (!item.active) return snapshot;
      if (kind === 'edit' && operation.details) next = { ...item, ...operation.details };
      else if (kind === 'remove') next = { ...item, active: false, removed: true, generation: id };
      else if (kind === 'buy') next = {
        ...item, active: false, generation: id, lastBought: revision,
        purchases: [{ quantity: item.quantity, note: item.note }, ...item.purchases].slice(0, 20),
      };
      else return snapshot;
    }
  }
  return { ...snapshot, revision, items: [...snapshot.items.filter(entry => entry.name !== operation.name), next] };
}

export function toList(snapshot: Snapshot): VisibleList {
  return {
    active: snapshot.items.filter(item => item.active).sort((a, b) => b.rank - a.rank)
      .map(({ name, quantity, note, generation }) => ({ name, quantity, note, generation })),
    history: snapshot.items.filter(item => item.lastBought !== null).sort((a, b) => b.lastBought! - a.lastBought!)
      .map(({ name, purchases, quantity, note }) => ({ name, purchases, latest: { quantity, note } })),
  };
}
