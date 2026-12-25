import { unitOf } from '../model';
import type { Item, Purchase, Unit } from '../model';

type Change<T> = { before: T; after: T };
type Measure = { quantity: number; unit: Unit };
export type ItemPatch = { note?: Change<string>; measure?: Change<Measure>; name?: string; boughtBefore?: { note: string; quantity: number; unit: Unit } };

export function itemPatch(original: Item, edited: Item): ItemPatch {
  const before = { quantity: original.quantity, unit: unitOf(original) };
  const after = { quantity: edited.quantity, unit: unitOf(edited) };
  const normalizedNote = original.note === edited.note ? original.note : edited.note.trim();
  return {
    ...(original.name !== edited.name ? { name: edited.name } : {}),
    ...(original.note !== normalizedNote ? { note: { before: original.note, after: normalizedNote } } : {}),
    ...(before.quantity !== after.quantity || before.unit !== after.unit ? { measure: { before, after } } : {}),
  };
}

// Weight and unit are one field: combining half of each editor's choice could
// make an invalid quantity or change what another person meant to buy.
export function applyItemPatch(item: Item, patch: ItemPatch): (Purchase & { name: string }) | undefined {
  if (patch.note && item.note !== patch.note.before && item.note !== patch.note.after) return;
  const sameMeasure = (measure: Measure) => item.quantity === measure.quantity && unitOf(item) === measure.unit;
  if (patch.measure && !sameMeasure(patch.measure.before) && !sameMeasure(patch.measure.after)) return;
  return {
    name: patch.name ?? item.name,
    note: patch.note?.after ?? item.note,
    quantity: patch.measure?.after.quantity ?? item.quantity,
    unit: patch.measure?.after.unit ?? unitOf(item),
  };
}
