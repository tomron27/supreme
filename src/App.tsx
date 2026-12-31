import { CategoryIcon } from './CategoryIcon';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { categoriesTitle } from './categoryTitle';
import { categorize, categoryKey, categoryLabel, departmentOrder, isDepartment } from './categoryDictionary';
import type { Department } from './categoryDictionary';
import { useCategories } from './data/categories';
import { canDispatch, canEditItems, canExportListRole } from './data/roles';
import type { ListRole } from './data/roles';
import { itemPatch } from './data/itemEdit';
import { AboutDialog } from './About';
import type { ItemPatch } from './data/itemEdit';
// The export sheet and the category editor are opened rarely, so they load on first use.
const ListExport = lazy(() => import('./ListExport').then(module => ({ default: module.ListExport })));
const CategoryDictionaryPanel = lazy(() => import('./CategoryDictionaryPanel').then(module => ({ default: module.CategoryDictionaryPanel })));
import { PopupHeader } from './PopupHeader';
import { Icon } from './art';
import { ListMenu } from './ListMenu';
import { AppVersion, TopBar } from './TopBar';
import { useLocale } from './i18n/locale';
import type { Messages } from './i18n/en';
import { MAX_NAME, MAX_NOTE, MAX_QUANTITY, nameKey, nameMatches, restoreItem, unitOf, validQuantity } from './model';
import type { Unit } from './model';
import type { Action, Scope, VisibleItem, VisibleList } from './data/list';
import { likelyDuplicate } from './nearName';
import { catalogCompletions } from './productCatalog';
import { useLongPress } from './useLongPress';
import type { HoldDrag } from './useLongPress';
import { useListReorder } from './useListReorder';
import { useSuggestionHold } from './useSuggestionHold';

const alphabet = { he: new Intl.Collator('he', { numeric: true, sensitivity: 'base' }), en: new Intl.Collator('en', { numeric: true, sensitivity: 'base' }) };

type Choice = { type: 'active' | 'history' | 'new'; name: string; quantity?: number; catalog?: boolean };
type Undo = Extract<Action, { kind: 'undo' }>;

type CategorySelection = Department | 'automatic';
const categoryEditorText = {
  he: { label: 'קטגוריה', automatic: (name: string) => `אוטומטי (${name})`, personal: 'רק אצלך ברשימה.',
    loading: 'טוען את הקטגוריות שלך…', offline: 'צריך אינטרנט לשינוי קטגוריה.', unavailable: 'הקטגוריות לא נטענו.', retry: 'טעינה מחדש',
    failed: 'הקטגוריה לא נשמרה.', saving: 'שומר קטגוריה…', rename: 'שומרים את השם החדש לפני בחירת קטגוריה.' },
  en: { label: 'Category', automatic: (name: string) => `Automatic (${name})`, personal: 'Just for you.',
    loading: 'Loading your categories…', offline: 'Connect to change the category.', unavailable: 'Categories didn’t load.', retry: 'Reload',
    failed: 'Category didn’t save.', saving: 'Saving category…', rename: 'Save the new name first, then choose a category.' },
};

type Editor = { name: string; generation?: string; scope: Scope };
type Dialog = { kind: 'near'; choice: Choice; existing: string; inHistory: boolean; andEdit: boolean } |
  { kind: 'rename'; from: VisibleItem; patch: ItemPatch; scope: Scope; existing: string } |
  { kind: 'replaceBought'; from: VisibleItem; patch: ItemPatch; scope: Scope; generation: string | null };

function Suggestion({ choice, index, selected, onChoose, onTouchState }: {
  choice: Choice; index: number; selected: boolean; onChoose: (andEdit: boolean) => void; onTouchState: (active: boolean) => void;
}) {
  const { messages: t } = useLocale();
  const gesture = useSuggestionHold(() => onChoose(false), () => onChoose(true), onTouchState);
  return <li id={`choice-${index}`} role="option" aria-selected={selected} {...gesture}>
    <span className="choice-icon"><Icon name={choice.type === 'active' ? 'arrow' : choice.type === 'history' ? 'history' : 'plus'} size={18}/></span>
    <span><bdi>{choice.name}</bdi><small>{choice.type === 'active' ? t.activeSuggestion(<bdi dir="ltr">{choice.quantity}</bdi>) : choice.type === 'history' ? t.pastSuggestion : choice.catalog ? t.catalogSuggestion : t.newSuggestion}</small></span>
  </li>;
}

function EditItem({ item, onSave, onCancel, onRemove, existing, dictionary, saving }: {
  item: VisibleItem; onSave: (patch: ItemPatch, category: CategorySelection | undefined) => Promise<boolean>; onCancel: () => void;
  onRemove: () => void; existing: Set<string>; dictionary: ReturnType<typeof useCategories>; saving: boolean;
}) {
  const { messages: t, direction, language } = useLocale();
  const categoryText = categoryEditorText[language];
  const initial = useRef(item);
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(String(item.quantity));
  const [note, setNote] = useState(item.note);
  const [unit, setUnit] = useState<Unit>(unitOf(item));
  const [selection, setSelection] = useState<CategorySelection | null>(null);
  const [categoryError, setCategoryError] = useState(false);
  const normalizedName = nameKey(name);
  const automatic = categorize(item.name).category;
  const storedCategory = dictionary.entries.get(categoryKey(item.name))?.category ?? 'automatic';
  const selectedCategory = selection ?? storedCategory;
  const categoryChanged = selection !== null && selection !== storedCategory;
  const nameChanged = normalizedName !== item.name;
  const ready = dictionary.status === 'ready' && !dictionary.busy;
  const duplicate = normalizedName !== item.name && existing.has(normalizedName);
  const n = Number(quantity);
  const quantityValid = quantity !== '' && validQuantity(n, unit);
  const valid = quantityValid && !!normalizedName && !duplicate && (!categoryChanged || (!nameChanged && ready)) && !saving;
  const min = unit === 'kg' ? .001 : 1;
  const adjust = (amount: number) => setQuantity(String(Math.min(MAX_QUANTITY, Math.max(min, Number((n + amount).toFixed(3))))));
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    setCategoryError(false);
    const patch = itemPatch(initial.current, { name: normalizedName, quantity: n, note, unit });
    const ok = await onSave(patch, categoryChanged ? selectedCategory : undefined);
    if (!ok) setCategoryError(true);
  }
  return <form className="editor" onSubmit={save} onKeyDown={event => {
    if (event.key === 'Escape' && !saving) onCancel();
  }} aria-label={t.editItem(item.name)} aria-busy={saving}>
    <fieldset className="edit-fields" disabled={saving}>
      <div className="edit-name">
        <label htmlFor="edit-name">{t.itemName}</label>
        <input id="edit-name" maxLength={MAX_NAME} required dir="auto" value={name} aria-invalid={duplicate}
          aria-describedby={duplicate ? 'edit-name-error' : undefined} onChange={event => setName(event.target.value)}/>
        {duplicate && <p className="edit-error" id="edit-name-error">{t.duplicateName}</p>}
      </div>
      <div className="edit-grid">
        <div>
          <label htmlFor="edit-quantity">{t.quantity}</label>
          <div className="measure-controls">
            <div className="stepper" dir="ltr">
              <button type="button" className="quiet" aria-label={t.decreaseQuantity} disabled={!quantityValid || n <= min} onClick={() => adjust(unit === 'kg' ? -.1 : -1)}><Icon name="minus" size={15}/></button>
              <input id="edit-quantity" dir="ltr" type="text" inputMode={unit === 'kg' ? 'decimal' : 'numeric'} maxLength={unit === 'kg' || quantity.includes('.') ? 7 : 3} required value={quantity}
                aria-describedby={!quantityValid && quantity ? 'edit-quantity-error' : undefined}
                onChange={event => setQuantity(event.target.value.replace(/,/g, '.').replace(unit === 'kg' ? /[^0-9.]/g : /[^0-9]/g, ''))}/>
              <button type="button" className="quiet" aria-label={t.increaseQuantity} disabled={!quantityValid || n >= MAX_QUANTITY} onClick={() => adjust(unit === 'kg' ? .1 : 1)}><Icon name="plus" size={15}/></button>
            </div>
            <div className="unit-toggle" role="group" aria-label={t.unit}>
              <button type="button" aria-pressed={unit === 'each'} onClick={() => setUnit('each')}>{t.each}</button>
              <button type="button" aria-pressed={unit === 'kg'} onClick={() => setUnit('kg')}>{t.kg}</button>
            </div>
          </div>
          {!quantityValid && quantity && <p className="edit-error" id="edit-quantity-error">{unit === 'kg' ? t.badWeight : t.badQuantity}</p>}
        </div>
        <div className="note-field">
          <label htmlFor="edit-note">{t.note}</label>
          <input id="edit-note" maxLength={MAX_NOTE} placeholder={t.notePlaceholder} dir={note ? 'auto' : direction} value={note} onChange={event => setNote(event.target.value)}/>
        </div>
      </div>
      <div className="edit-category">
        <label htmlFor="edit-category">{categoryText.label}</label>
        <div className="edit-category-input">
          <span aria-hidden="true"><CategoryIcon category={selectedCategory === 'automatic' ? automatic : selectedCategory}/></span>
          <select id="edit-category" value={selectedCategory} aria-describedby="edit-category-hint" disabled={!ready || !normalizedName || (nameChanged && !selection)}
            onChange={event => {
              const value = event.target.value;
              if (value === 'automatic' || isDepartment(value)) setSelection(value === storedCategory ? null : value);
              setCategoryError(false);
            }}>
            <option value="automatic">{categoryText.automatic(categoryLabel(automatic, language))}</option>
            {departmentOrder.map(category => <option key={category} value={category}>{categoryLabel(category, language)}</option>)}
          </select>
        </div>
        <div className="edit-category-hint" id="edit-category-hint">{nameChanged ? categoryText.rename : categoryText.personal}</div>
        {dictionary.status === 'offline' && <p className="edit-category-hint" role="status">{categoryText.offline}</p>}
        {dictionary.status === 'loading' && <p className="edit-category-hint" role="status">{categoryText.loading}</p>}
        {dictionary.status === 'failed' && <p className="edit-category-hint" role="status">{categoryText.unavailable} <button type="button" className="quiet" onClick={dictionary.reload}>{categoryText.retry}</button></p>}
        {categoryError && <p className="edit-error" role="alert">{categoryText.failed}</p>}
      </div>
      <div className="edit-actions">
        <button className="primary" type="submit" disabled={!valid}>{t.save}</button>
        <button className="edit-delete" type="button" onClick={onRemove}>{t.deleteEditItem}</button>
      </div>
    </fieldset>
    {saving && <p className="edit-category-hint" role="status">{categoryText.saving}</p>}
  </form>;
}

function ItemRow({ scope, drag, onEdit, children, readOnly }: {
  scope: Scope; drag?: HoldDrag; onEdit: () => void; children: ReactNode; readOnly: boolean;
}) {
  const gestures = useLongPress(drag);
  if (readOnly) return <div className={`${scope === 'active' ? 'item-line' : 'history-line'} readonly-item-line`}>{children}</div>;
  return <div className={scope === 'active' ? 'item-line' : 'history-line'} {...gestures} onClick={event => {
    if (event.target instanceof Element && !event.target.closest('button,[data-row-control]')) onEdit();
  }}>{children}</div>;
}

// One short beat: long enough to notice a mistaken tick, short enough to feel instant.
const buyFeedbackMs = 180;

export default function App({ list, dispatch: sendAction, storageProblem, shared = false, userId, message, account, preserveDemo, title, controls, role = 'owner', authorizeExport }: {
  list: VisibleList; dispatch: (action: Action) => void; storageProblem: boolean; shared?: boolean; userId?: string; message?: ReactNode; account?: ReactNode; preserveDemo?: () => void;
  title?: string; controls?: (actions: ReactNode, exportAction: ReactNode) => ReactNode;
  role?: ListRole; authorizeExport?: () => Promise<boolean>;
}) {
  const { messages: t, direction, language, other, toggle } = useLocale();
  const canEdit = canEditItems(role);
  const canExport = canExportListRole(role);
  const dispatch = (action: Action) => { if (canDispatch(role, action)) sendAction(action); };
  const [query, setQuery] = useState('');
  const [showChoices, setShowChoices] = useState(false);
  const [choiceIndex, setChoiceIndex] = useState(-1);
  const suggestionTouch = useRef<{ blurred: boolean } | null>(null);
  const [editing, setEditing] = useState<Editor | null>(null);
  const [pendingEdit, setPendingEdit] = useState<string | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const categoryCommit = useRef(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const dialogElement = useRef<HTMLDialogElement>(null);
  const [highlight, setHighlight] = useState('');
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [announcement, setAnnouncement] = useState<((messages: Messages) => string) | null>(null);
  const [sortMode, setSortMode] = useState<'manual' | 'alphabetical' | 'category'>('category');
  const [filter, setFilter] = useState<Department | null>(null);
  const [categoryOpen,setCategoryOpen] = useState(false);
  const dictionary = useCategories(userId);
  const settings = useRef<HTMLDialogElement>(null);
  const about = useRef<HTMLDialogElement>(null);
  const shell = useRef<HTMLElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportPending, setExportPending] = useState(false);
  const [exportDenied, setExportDenied] = useState(false);
  useEffect(() => {
    if (!canExport) { setExportOpen(false); setExportDenied(false); }
    if (!canEdit) { setEditing(null); setDialog(null); setUndo(null); }
  }, [canEdit, canExport]);
  const categoryOf = (name: string) => categorize(name, dictionary.entries).category;
  const activeCategories = new Map(list.active.map(item => [item.name, categoryOf(item.name)] as const));
  const visibleDepartments = new Set(activeCategories.values());
  const filterOptions = departmentOrder.filter(dept => dept === filter || visibleDepartments.has(dept));
  const sortedItems = sortMode === 'category' ? departmentOrder.flatMap(dept => list.active.filter(item => activeCategories.get(item.name) === dept)) :
    sortMode === 'alphabetical' ? list.active.slice().sort((a,b) => alphabet[language].compare(a.name,b.name)) : list.active;
  const displayedItems = filter ? sortedItems.filter(item => activeCategories.get(item.name) === filter) : sortedItems;
  const activeList = useRef<HTMLUListElement>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const revealRow = useRef<{ name: string; block: ScrollLogicalPosition } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const shoppingTitle = useRef<HTMLDivElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterEdit = useRef<Editor | null>(null);
  const focusNewEditor = useRef(false);
  const queryName = nameKey(query);
  const activeMatch = list.active.find(item => item.name === queryName);
  const historyMatch = list.history.find(item => item.name === queryName);
  const activeNames = new Set(list.active.map(item => item.name));
  const reusable = list.history.filter(entry => !activeNames.has(entry.name));
  const bought = reusable.map(record => ({ ...restoreItem(record.name, record), generation: record.generation }));
  const scopedReorder = sortMode === 'category' || filter !== null;
  const peersOf = (item: VisibleItem) => list.active.filter(row => activeCategories.get(row.name) === activeCategories.get(item.name));
  const canMove = (item: VisibleItem) => canEdit && !editing && sortMode !== 'alphabetical' && displayedItems.length > 1 && (!scopedReorder || peersOf(item).length > 1);
  const reorder = useListReorder(displayedItems, (item, before) => {
    if (scopedReorder) {
      dispatch({kind:'move_slots',name:item.name,before:before?.name??null,cohort:peersOf(item).map(({name,generation})=>({name,generation}))});
    } else dispatch({ kind: 'move', name: item.name, expected: item.generation, before: before?.name ?? null, beforeExpected: before?.generation });
    setAnnouncement(() => (messages: Messages) => messages.itemMoved(item.name));
  }, activeList, scopedReorder ? item => activeCategories.get(item.name)! : undefined);
  const names = new Set([...activeNames, ...reusable.map(entry => entry.name)]);
  const exactChoice: Choice | undefined = !queryName ? undefined : activeMatch ?
    { type: 'active', name: activeMatch.name, quantity: activeMatch.quantity } :
    { type: historyMatch ? 'history' : 'new', name: queryName };
  const choices: Choice[] = [];
  if (exactChoice) {
    if (exactChoice.type !== 'new') choices.push(exactChoice);
    const limit = exactChoice.type === 'new' ? 5 : 6;
    for (const entry of reusable) {
      if (choices.length >= limit) break;
      if (entry.name !== queryName && nameMatches(entry.name, queryName)) choices.push({ type: 'history', name: entry.name });
    }
    for (const item of list.active) {
      if (choices.length >= limit) break;
      if (item.name !== queryName && nameMatches(item.name, queryName)) choices.push({ type: 'active', name: item.name, quantity: item.quantity });
    }
    for (const name of catalogCompletions(queryName, new Set([...names].map(categoryKey)), limit - choices.length)) {
      choices.push({ type: 'new', name, catalog: true });
    }
    if (exactChoice.type === 'new') choices.push(exactChoice);
  }
  const dropdown = showChoices && choices.length > 0;
  function dismissSuggestions() { setShowChoices(false); setChoiceIndex(-1); }
  function suggestionTouchState(active: boolean) {
    if (active) { suggestionTouch.current ??= { blurred: false }; return; }
    const previous = suggestionTouch.current;
    suggestionTouch.current = null;
    if (previous?.blurred) dismissSuggestions();
  }
  const isEditing = (item: VisibleItem, scope: Scope) => Boolean(editing?.scope === scope && editing.name === item.name && editing.generation === item.generation);

  useEffect(() => {
    if (!editing) return;
    const source = editing.scope === 'active' ? list.active : list.history.filter(item => !list.active.some(active => active.name === item.name));
    if (!source.some(item => item.name === editing.name && item.generation === editing.generation)) setEditing(null);
  }, [editing, list.active, list.history]);

  useEffect(() => {
    const element = dialogElement.current;
    if (dialog && element && !element.open) {
      element.showModal();
      element.querySelector<HTMLButtonElement>('.initial-dialog-action')?.focus();
    }
    if (!dialog && element?.open) element.close();
  }, [dialog]);

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 9000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(''), 1900);
    return () => window.clearTimeout(timer);
  }, [highlight]);

  useEffect(() => {
    if (editing && focusNewEditor.current) {
      document.getElementById('edit-quantity')?.focus();
      focusNewEditor.current = false;
    }
    if (editing === null && focusAfterEdit.current) {
      const target = focusAfterEdit.current;
      rows.current.get(`${target.scope}:${target.name}`)?.querySelector<HTMLButtonElement>('.row-edit-target')?.focus();
      focusAfterEdit.current = null;
    }
  }, [editing]);

  useEffect(() => {
    const target = revealRow.current;
    if (!target) return;
    const row = rows.current.get(`active:${target.name}`);
    if (!row) return;
    revealRow.current = null;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: target.block });
  }, [list.active, filter]);

  useEffect(() => {
    if (!pendingEdit) return;
    const item = list.active.find(row => row.name === pendingEdit);
    if (item && rows.current.has(`active:${pendingEdit}`)) {
      openEditor(item, 'active');
    } else {
      const timeout = window.setTimeout(() => setPendingEdit(null), 5000);
      return () => window.clearTimeout(timeout);
    }
  }, [pendingEdit, list.active, filter]);

  function choose(choice: Choice, fromHistory = false, allowSeparate = false, andEdit = false) {
    if (!canEdit) return;
    if (andEdit && categoryCommit.current) return;
    setPendingEdit(null);
    const name = choice.name;
    if (choice.type === 'new' && !allowSeparate && !names.has(name)) {
      const near = likelyDuplicate(name, [...names]);
      if (near) {
        setDialog({ kind: 'near', choice, existing: near, inHistory: !activeNames.has(near), andEdit });
        setShowChoices(false); setChoiceIndex(-1);
        return;
      }
    }
    setQuery(''); setShowChoices(false); setChoiceIndex(-1);
    const existing = list.active.find(item => item.name === name);
    if (filter && categoryOf(name) !== filter) {
      setFilter(null);
      if (existing && !andEdit) revealRow.current = { name, block: 'center' };
    }
    if (existing) {
      if (andEdit) { openEditor(existing, 'active'); return; }
      const row = rows.current.get(`active:${name}`);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'center' });
      setHighlight(name);
      setAnnouncement(() => (messages: Messages) => messages.alreadyAdded(name));
      return;
    }
    if (fromHistory && !andEdit) revealRow.current = { name, block: 'nearest' };
    if (andEdit) setPendingEdit(name);
    // Vegetables and fruit are bought by weight, so they start as one kilo.
    if (categorize(name).category === 'produce') kgDefault.current.add(name);
    dispatch({ kind: 'add', name });
    setAnnouncement(() => (messages: Messages) => choice.type === 'history' ? messages.itemRestored(name) : messages.itemAdded(name));
    if (fromHistory) {
      setHighlight(name);
    } else if (!andEdit) {
      input.current?.focus({ preventScroll: true });
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (exactChoice) choose(exactChoice);
  }

  function inputKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && dropdown && (choiceIndex >= 0 || event.shiftKey)) {
      event.preventDefault();
      const choice = choiceIndex >= 0 ? choices[choiceIndex] : exactChoice;
      if (choice) choose(choice, false, false, event.shiftKey);
    } else if (event.key === 'Escape') {
      setShowChoices(false); setChoiceIndex(-1);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && choices.length) {
      event.preventDefault();
      setShowChoices(true);
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      setChoiceIndex(index => index < 0 ? (offset > 0 ? 0 : choices.length - 1) : (index + offset + choices.length) % choices.length);
    }
  }

  function closeEditor(name = editing?.name) {
    focusAfterEdit.current = editing && name ? { ...editing, name } : null;
    setEditing(null);
  }

  function closeDialog() {
    dialogElement.current?.close();
    setDialog(null);
  }

  function openEditor(item: VisibleItem, scope: Scope) {
    if (!canEdit || categoryCommit.current) return;
    setPendingEdit(null);
    preserveDemo?.();
    focusNewEditor.current = true;
    setEditing({ name: item.name, generation: item.generation, scope });
  }

  function saveEdit(from: VisibleItem, patch: ItemPatch, scope: Scope, allowSeparate = false, replaceBoughtGeneration?: string | null) {
    if (!isEditing(from, scope)) return;
    if (patch.name && !allowSeparate) {
      const target = reusable.find(entry => entry.name === patch.name);
      if (target) {
        const previous = restoreItem(target.name, target);
        const boughtBefore = { note: previous.note, quantity: previous.quantity, unit: unitOf(previous) };
        setDialog({ kind: 'replaceBought', from, patch: { ...patch, boughtBefore }, scope, generation: target.generation ?? null });
        return;
      }
      const near = likelyDuplicate(patch.name, [...names].filter(name => name !== from.name));
      if (near) { setDialog({ kind: 'rename', from, patch, scope, existing: near }); return; }
    }
    dispatch({ kind: 'edit', name: from.name, scope, patch, expected: from.generation, replaceBoughtGeneration });
    const updatedName = patch.name ?? from.name;
    closeEditor(updatedName);
    if (!shared) setAnnouncement(() => (messages: Messages) => messages.itemSaved(updatedName));
  }

  async function saveFromEditor(from: VisibleItem, patch: ItemPatch, scope: Scope, category: CategorySelection | undefined) {
    if (categoryCommit.current || !isEditing(from, scope)) return false;
    if (category !== undefined) {
      // The category dictionary is personal and keyed by name, not by list row.
      if (patch.name) return false;
      const nextCategory = category === 'automatic' ? null : category;
      categoryCommit.current = true;
      setSavingCategory(true);
      try {
        if (!await dictionary.save(from.name, nextCategory)) return false;
        if (scope === 'active' && filter && (nextCategory ?? categorize(from.name).category) !== filter) setFilter(null);
      } finally {
        categoryCommit.current = false;
        setSavingCategory(false);
      }
    }
    if (!Object.keys(patch).length) {
      // A category-only save must not create a shared-list operation.
      closeEditor();
      if (category !== undefined) setAnnouncement(() => (messages: Messages) => messages.itemSaved(from.name));
    } else saveEdit(from, patch, scope);
    return true;
  }

  function editForm(item: VisibleItem, scope: Scope) {
    return <EditItem item={item} existing={activeNames} onCancel={() => closeEditor()} dictionary={dictionary} saving={savingCategory}
      onSave={(patch, category) => saveFromEditor(item, patch, scope, category)} onRemove={() => remove(item, scope)}/>;
  }

  function rowEditButton(item: VisibleItem, scope: Scope) {
    const { category } = categorize(item.name, dictionary.entries);
    const label = categoryLabel(category, language);
    const keyboardReorder=scope === 'active' && canMove(item);
    const content = <>
      <span className="item-identity"><span className="item-category-icon" aria-hidden="true" title={label}><CategoryIcon category={category}/></span>
      <span className="item-text"><span><bdi className="item-name" dir="auto">{item.name}</bdi></span>
        {(scope === 'active' || !canEdit) && item.note && <span><bdi className="item-note" dir="auto">{item.note}</bdi></span>}
      </span></span>
      {(scope === 'active' || !canEdit) && (unitOf(item) === 'kg' ? <span className="quantity weight" aria-label={t.quantityLabel(item.quantity, true)}><bdi dir="ltr">{item.quantity}</bdi> {t.kg}</span> :
        <bdi className="quantity" aria-label={t.quantityLabel(item.quantity)}>×{item.quantity}</bdi>)}
    </>;
    if (!canEdit) return <div className="row-edit-target row-view-target">{content}</div>;
    return <button className="row-edit-target" type="button" aria-label={t.editItem(item.name)} aria-expanded={isEditing(item, scope)} aria-description={keyboardReorder ? `${label}. ${t.sortHint}` : label}
      aria-keyshortcuts={keyboardReorder ? "Alt+ArrowUp Alt+ArrowDown Alt+Home Alt+End" : undefined}
      onKeyDown={keyboardReorder ? event=>reorder.keyboard(item,event) : undefined}
      onClick={() => openEditor(item, scope)}>{content}</button>;
  }

  function rowActionButton(item: VisibleItem, scope: Scope) {
    if (!canEdit) return null;
    if (isEditing(item, scope)) return <button className="item-remove item-back quiet" type="button" data-row-control title={t.backFromEdit}
      aria-label={t.backFromEdit} disabled={savingCategory} onClick={() => closeEditor()}><Icon name="back" size={20}/></button>;
    return <button className="item-remove quiet" type="button" data-row-control title={t.remove}
      aria-label={t.removeItem(item.name)} onClick={() => remove(item, scope)}><Icon name="close" size={17}/></button>;
  }

  const kgDefault = useRef(new Set<string>());
  useEffect(() => {
    for (const name of [...kgDefault.current]) {
      const item = list.active.find(candidate => candidate.name === name);
      if (!item) continue;
      kgDefault.current.delete(name);
      if (unitOf(item) === 'each' && item.quantity === 1)
        dispatch({ kind: 'edit', name, expected: item.generation, scope: 'active', patch: { measure: { before: { quantity: 1, unit: 'each' }, after: { quantity: 1, unit: 'kg' } } } });
    }
  }, [list.active]);
  const [buying, setBuying] = useState<string[]>([]);
  const buyTimers = useRef(new Map<string, number>());
  useEffect(() => () => { for (const timer of buyTimers.current.values()) window.clearTimeout(timer); }, []);

  function buy(item: VisibleItem) {
    if (categoryCommit.current && isEditing(item, 'active')) return;
    if (editing?.name === item.name) setEditing(null);
    setAnnouncement(() => (messages: Messages) => messages.itemBought(item.name));
    if (buyTimers.current.has(item.name)) return;
    // A tick leaves the row on screen for one short breath, so a mistaken mark is
    // seen before the item drops to the bought list.
    setBuying(names => [...names, item.name]);
    buyTimers.current.set(item.name, window.setTimeout(() => {
      buyTimers.current.delete(item.name);
      setBuying(names => names.filter(name => name !== item.name));
      listHeading.current?.focus({ preventScroll: true });
      dispatch({ kind: 'buy', name: item.name, expected: item.generation });
      setUndo(null);
    }, buyFeedbackMs));
  }

  function remove(item: VisibleItem, scope: Scope) {
    if (editing?.name === item.name) setEditing(null);
    (scope === 'history' ? historyHeading : listHeading).current?.focus({ preventScroll: true });
    if (scope === 'history') {
      dispatch({ kind: 'delete', name: item.name, scope, expected: item.generation });
      if (undo?.name === item.name) setUndo(null);
      setAnnouncement(() => (messages: Messages) => messages.itemRemovedFromHistory(item.name));
      return;
    }
    const position = list.active.findIndex(row => row.name === item.name);
    const removal = globalThis.crypto?.randomUUID?.() ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
      (byte, index) => ([4, 10].includes(index) ? (byte & 0x3f) | (index === 4 ? 0x40 : 0x80) : byte).toString(16).padStart(2, '0'))
      .join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    dispatch({ kind: 'remove', name: item.name, id: removal, expected: item.generation });
    setAnnouncement(() => (messages: Messages) => messages.itemRemoved(item.name));
    setUndo({ kind: 'undo', name: item.name, removal, position, item });
  }

  function focusListMenu() { shell.current?.querySelector<HTMLButtonElement>('.compact-top-menu .list-menu-trigger')?.focus({ preventScroll: true }); }
  const exportTrigger = useRef<HTMLButtonElement>(null);
  const exportLabel = language === 'he' ? t.exportShort : t.exportTitle;
  async function openExport() {
    if (!canExport || exportPending) return;
    setExportDenied(false);
    if (!authorizeExport) { setExportOpen(true); return; }
    setExportPending(true);
    try {
      if (await authorizeExport()) setExportOpen(true);
      else setExportDenied(true);
    } catch { setExportDenied(true); }
    finally { setExportPending(false); }
  }
  const exportAction = canExport ? <button ref={exportTrigger} type="button" className={`quiet ${controls ? 'list-icon-action' : 'list-export-button'}`}
    aria-label={exportLabel} title={controls ? exportLabel : undefined} aria-haspopup="dialog"
    disabled={exportPending} onClick={() => void openExport()}>{controls ? <Icon name="export" size={17}/> : exportLabel}</button> : null;
  const actions = <>
    {canEdit && <button type="button" className="quiet" aria-haspopup="dialog" onClick={() => setCategoryOpen(true)}>{categoriesTitle(language)}</button>}
    {account && <button type="button" className="quiet" aria-haspopup="dialog" onClick={() => settings.current?.showModal()}>{t.accountSettings}</button>}
    <button type="button" className="quiet" aria-haspopup="dialog" onClick={() => about.current?.showModal()}>{t.about}</button>
    <button type="button" className="quiet" lang={other.language} aria-label={other.messages.switchTo}
      onClick={toggle}><bdi dir={other.direction}>{other.messages.languageName}</bdi></button>
    <AppVersion/>
  </>;
  return <main className="shell compact-shell" ref={shell}>
    <TopBar compact actions={!controls && <ListMenu className="compact-top-menu" label={t.moreOptions} icon={<Icon name="more" size={20}/>}>{exportAction}{actions}</ListMenu>}/>
    {controls ? controls(actions, exportAction) : <h1 className="compact-title" id="title">{title ? <bdi dir="auto">{title}</bdi> : t.shoppingList}</h1>}

    {storageProblem && <p className="storage-warning" role="status">{t.localWarning}</p>}
    {message}
    {exportDenied && canExport && <p role="alert">{t.exportUnavailable}</p>}
    <div className="workspace">
      <section className="shopping" aria-labelledby="active-title">
        {canEdit && <div className="composer-wrap">
          <form className="composer" onSubmit={submit} onBlur={event => {
            if (event.currentTarget.contains(event.relatedTarget)) return;
            // On Android the keyboard can give up focus while a suggestion is
            // still being held. Do not unmount its release handler mid-gesture.
            if (suggestionTouch.current) suggestionTouch.current.blurred = true;
            else dismissSuggestions();
          }}>
            <label className="sr-only" htmlFor="item-entry">{t.entryName}</label>
            <input id="item-entry" ref={input} className="add-input" role="combobox" aria-autocomplete="list"
              aria-expanded={dropdown} aria-keyshortcuts="Shift+Enter" aria-controls={dropdown ? 'item-matches' : undefined}
              aria-activedescendant={dropdown && choiceIndex >= 0 ? `choice-${choiceIndex}` : undefined}
              type="text" dir={query ? 'auto' : direction} autoComplete="off" enterKeyHint="go" maxLength={MAX_NAME}
              placeholder={t.compactAdd} value={query} onFocus={() => setShowChoices(true)} onKeyDown={inputKeys}
              onChange={event => { setPendingEdit(null); setQuery(event.target.value); setShowChoices(true); setChoiceIndex(-1); }}/>
            <button className="primary add-button" type="submit" aria-label={activeMatch ? t.jumpToItem : historyMatch ? t.restoreToList : t.addItem}>
              <Icon name={activeMatch ? 'arrow' : historyMatch ? 'history' : 'plus'} size={20}/>
              <span>{activeMatch ? t.jump : historyMatch ? t.restore : t.add}</span>
            </button>
            {dropdown && <ul id="item-matches" className="choices" role="listbox" aria-label={t.suggestions}>
              {choices.map((choice, index) => <Suggestion key={`${choice.type}:${choice.name}`} choice={choice} index={index}
                selected={index === choiceIndex} onChoose={andEdit => choose(choice, false, false, andEdit)}
                onTouchState={suggestionTouchState}/>)}
            </ul>}
          </form>
        </div>}

        <div className="section-title shopping-title" ref={shoppingTitle}>
          <h2 id="active-title" ref={listHeading} tabIndex={-1}>{t.toBuy}</h2>
          <span className="counter" dir="ltr">{filter ? `${displayedItems.length}/${list.active.length}` : list.active.length}</span>
          <div className="shopping-tools">
              <ListMenu className="compact-sort" label={t.sortTitle} icon={<><Icon name="sort" size={17}/>{t.sortTitle}{sortMode !== 'manual' && <span className="sort-state">{sortMode === 'alphabetical' ? t.sortAlphabet : t.sortCategoryShort}</span>}</>}>
                <button type="button" className="quiet" aria-label={t.sortManualLabel} aria-pressed={sortMode === 'manual'} onClick={() => setSortMode('manual')}>{t.sortManual}</button>
                <button type="button" className="quiet" aria-label={t.sortAlphabetLabel} aria-pressed={sortMode === 'alphabetical'} onClick={() => setSortMode('alphabetical')}>{t.sortAlphabet}</button>
                <button type="button" className="quiet" aria-pressed={sortMode === 'category'} onClick={() => setSortMode('category')}>{t.sortCategory}</button>
              </ListMenu>
              {(filterOptions.length > 0) && <ListMenu className={`category-filter${filter ? ' is-filtered' : ''}`} label={filter ? t.filteredBy(categoryLabel(filter,language)) : t.filterCategory}
                icon={<>{filter ? <CategoryIcon category={filter}/> : <Icon name="filter" size={17}/>}<span className="filter-trigger-text">{t.filterShort}</span></>}>
                <button type="button" className="quiet" aria-pressed={filter === null} onClick={() => { setFilter(null);setEditing(null); }}><Icon name="filter" size={17}/>{t.filterAll}</button>
                {filterOptions.map(dept => <button key={dept} type="button" className="quiet" aria-pressed={filter === dept}
                  disabled={savingCategory} onClick={() => { setFilter(dept);setEditing(null); }}><CategoryIcon category={dept}/>{categoryLabel(dept, language)}</button>)}
              </ListMenu>}
          </div>
        </div>
        {filter && <div className="category-filter-summary" role="status"><span>{t.filteredBy(categoryLabel(filter,language))}</span>
          <button className="quiet" type="button" onClick={() => {setFilter(null);shoppingTitle.current?.querySelector<HTMLButtonElement>('.category-filter .list-menu-trigger')?.focus();}}>{t.filterClear}</button></div>}
        {filter && displayedItems.length === 0 ? <div className="empty"><Icon name="filter" size={24}/><strong>{t.filterEmpty}</strong></div> : list.active.length === 0 ? <div className="empty"><Icon name="basket" size={28}/><strong>{t.empty}</strong></div> :
          <ul ref={activeList} className={`active-list${reorder.ghost ? ' direct-dragging' : ''}${reorder.preview?.before === null && !reorder.preview.after ? ' drop-end' : ''}`} aria-label={t.activeItems}>
            {displayedItems.map(item => <li key={item.name} ref={node => { if (node) rows.current.set(`active:${item.name}`, node); else rows.current.delete(`active:${item.name}`); }}
              tabIndex={-1} data-sort-item={item.name} className={`item ${buying.includes(item.name) ? 'buying' : ''}${highlight === item.name ? 'highlight' : ''}${reorder.preview?.name === item.name || reorder.ghost?.name === item.name ? ' moving-item' : ''}${reorder.preview?.before === item.name ? ' drop-before' : ''}${reorder.preview?.after === item.name ? ' drop-after' : ''}`} aria-label={`${item.name}, ${t.quantityLabel(item.quantity, unitOf(item) === 'kg')}`}>
              <ItemRow readOnly={!canEdit} scope="active" onEdit={() => openEditor(item, 'active')}
                drag={canMove(item) ? reorder.direct(item) : undefined}>
                {canEdit && <button className="purchase-button check-button" type="button" data-row-control aria-label={t.markBought(item.name)} disabled={savingCategory && isEditing(item, 'active')} onClick={() => buy(item)}>
                  <span className="checkbox"><Icon name="check" size={14}/></span>
                </button>}
                {rowEditButton(item, 'active')}{rowActionButton(item, 'active')}
              </ItemRow>
              {isEditing(item, 'active') && editForm(item, 'active')}
            </li>)}
          </ul>}
      </section>

      <section className="history" aria-labelledby="history-title">
        <div className="section-title history-title">
          <div className="history-icon"><Icon name="history" size={20}/></div>
          <h2 id="history-title" ref={historyHeading} tabIndex={-1}>{t.pastPurchases}</h2>
          <span className="counter" dir="ltr">{reusable.length}</span>
          <div className="history-tools">
            {reusable.length > 3 && <button className="history-toggle quiet" type="button"
              aria-label={historyExpanded ? t.collapseHistory : t.expandHistory}
              aria-expanded={historyExpanded} aria-controls="history-items" onClick={event => {
                event.currentTarget.focus({ preventScroll: true });
                if (categoryCommit.current) return;
                if (historyExpanded && editing?.scope === 'history' && !reusable.slice(0, 3).some(item => item.name === editing.name)) setEditing(null);
                setHistoryExpanded(!historyExpanded);
              }}><Icon name="chevron" size={22}/></button>}
          </div>
        </div>
        {canEdit && reusable.length > 0 && <p className="sr-only">{t.historyHint}</p>}
        {reusable.length > 0 && <ul id="history-items" className="history-list" aria-label={t.restorableItems}>
          {(historyExpanded ? bought : bought.slice(0, 3)).map(item =>
            <li key={item.name} ref={node => { if (node) rows.current.set(`history:${item.name}`, node); else rows.current.delete(`history:${item.name}`); }}>
              <ItemRow readOnly={!canEdit} scope="history" onEdit={() => openEditor(item, 'history')}>
                {canEdit && <button className="reuse quiet" type="button" data-row-control aria-label={t.restoreItem(item.name)} disabled={savingCategory && isEditing(item, 'history')} onClick={() => choose({ type: 'history', name: item.name }, true)}>
                  <Icon name="plus" size={19}/>
                </button>}
                {rowEditButton(item, 'history')}{rowActionButton(item, 'history')}
              </ItemRow>
              {isEditing(item, 'history') && editForm(item, 'history')}
            </li>)}
        </ul>}
      </section>
    </div>

    {reorder.ghost && <div className="drag-ghost" style={{left:reorder.ghost.x,top:reorder.ghost.y}} aria-hidden="true"><CategoryIcon category={categoryOf(reorder.ghost.name)}/><bdi dir="auto">{reorder.ghost.name}</bdi></div>}
    {categoryOpen && <Suspense fallback={null}><CategoryDictionaryPanel open onClose={() => {setCategoryOpen(false);focusListMenu();}} dictionary={dictionary}/></Suspense>}

    <dialog className="decision-dialog" ref={dialogElement} aria-labelledby="decision-title" aria-describedby="decision-text" onCancel={event => { event.preventDefault(); closeDialog(); }}>
      {dialog?.kind === 'near' && <>
        <PopupHeader id="decision-title" onDismiss={closeDialog}>{t.similarItem}</PopupHeader>
        <p id="decision-text">{t.similarPrompt(dialog.inHistory, <bdi>{dialog.existing}</bdi>, <bdi>{dialog.choice.name}</bdi>)}</p>
        <div className="decision-actions decision-options">
          <button className="primary initial-dialog-action" type="button" onClick={() => {
            closeDialog(); choose({ type: dialog.inHistory ? 'history' : 'active', name: dialog.existing }, dialog.inHistory, true, dialog.andEdit);
          }}>{dialog.inHistory ? t.restoreExisting : t.jumpToItem}</button>
          <button className="quiet decision-secondary" type="button" onClick={() => { closeDialog(); choose(dialog.choice, false, true, dialog.andEdit); }}>{t.addSeparate}</button>
          <button className="quiet decision-cancel" type="button" onClick={closeDialog}>{t.cancel}</button>
        </div>
      </>}
      {dialog?.kind === 'replaceBought' && <>
        <PopupHeader id="decision-title" onDismiss={closeDialog}>{t.replaceBoughtTitle}</PopupHeader>
        <p id="decision-text">{t.replaceBoughtPrompt(<bdi dir="auto">{dialog.patch.name!}</bdi>)}</p>
        <div className="decision-actions">
          <button className="quiet initial-dialog-action" type="button" onClick={closeDialog}>{t.cancel}</button>
          <button className="primary" type="button" onClick={() => {
            closeDialog(); saveEdit(dialog.from, dialog.patch, dialog.scope, true, dialog.generation);
          }}>{t.replaceBoughtConfirm}</button>
        </div>
      </>}
      {dialog?.kind === 'rename' && <>
        <PopupHeader id="decision-title" onDismiss={closeDialog}>{t.similarName}</PopupHeader>
        <p id="decision-text">{t.renamePrompt(<bdi>{dialog.existing}</bdi>, <bdi>{dialog.patch.name!}</bdi>)}</p>
        <div className="decision-actions">
          <button className="quiet initial-dialog-action" type="button" onClick={closeDialog}>{t.backToEditing}</button>
          <button className="primary" type="button" onClick={() => { closeDialog(); saveEdit(dialog.from, dialog.patch, dialog.scope, true); }}>{t.saveSeparate}</button>
        </div>
      </>}
    </dialog>
    {exportOpen && canExport && <Suspense fallback={null}><ListExport title={title} active={sortedItems} bought={reusable.map(record => restoreItem(record.name, record))} onClose={() => { setExportOpen(false); if (controls) exportTrigger.current?.focus({ preventScroll: true }); else focusListMenu(); }}/></Suspense>}
    {account ? <dialog ref={settings} className="decision-dialog compact-settings" aria-labelledby="compact-settings-title" onClose={focusListMenu}>
      <PopupHeader id="compact-settings-title">{t.accountSettings}</PopupHeader>
      {account}
    </dialog> : <footer><Icon name="local" size={17}/> {t.localFooter}</footer>}
    <AboutDialog dialog={about} onClose={focusListMenu}/>
    <p className="sr-only" role="status">{announcement?.(t)}</p>
    {undo && <div className="toast"><span>{t.removedToast(<bdi>{undo.name}</bdi>)}</span><button type="button" onClick={() => {
      if (list.active.some(item => item.name === undo.name)) setAnnouncement(() => (messages: Messages) => messages.alreadyOnList);
      else { dispatch(undo); setAnnouncement(() => (messages: Messages) => messages.undone); }
      setUndo(null);
      listHeading.current?.focus({ preventScroll: true });
    }}>{t.undo}</button></div>}
  </main>;
}
