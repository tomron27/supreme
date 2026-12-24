import { useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { GroceryArt, Icon } from './art';
import { Brand } from './Brand';
import { MAX_NAME, MAX_NOTE, MAX_QUANTITY, nameKey, nameMatches, restoreItem, unitOf, validQuantity } from './model';
import type { Unit } from './model';
import type { Action, Scope, VisibleItem, VisibleList } from './data/list';
import { likelyDuplicate } from './nearName';
import { useLongPress } from './useLongPress';

type Choice = { type: 'active' | 'history' | 'new'; name: string; quantity?: number };
type Undo = Extract<Action, { kind: 'undo' }>;

type Editor = { name: string; generation?: string; scope: Scope };
type Dialog = { kind: 'near'; choice: Choice; existing: string; inHistory: boolean } |
  { kind: 'rename'; from: VisibleItem; updated: VisibleItem; scope: Scope; existing: string } |
  { kind: 'delete'; item: VisibleItem; scope: Scope };

function EditItem({ item, onSave, onCancel, onRemove, onDelete, existing, scope }: {
  item: VisibleItem; onSave: (item: VisibleItem) => void; onCancel: () => void;
  onRemove?: () => void; onDelete: () => void; existing: Set<string>; scope: Scope;
}) {
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(String(item.quantity));
  const [note, setNote] = useState(item.note);
  const [unit, setUnit] = useState<Unit>(unitOf(item));
  const normalizedName = nameKey(name);
  const duplicate = normalizedName !== item.name && existing.has(normalizedName);
  const n = Number(quantity);
  const quantityValid = quantity !== '' && validQuantity(n, unit);
  const valid = quantityValid && !!normalizedName && !duplicate;
  const min = unit === 'kg' ? .001 : 1;
  const adjust = (amount: number) => setQuantity(String(Math.min(MAX_QUANTITY, Math.max(min, Number((n + amount).toFixed(3))))));
  function save(event: FormEvent) {
    event.preventDefault();
    if (valid) onSave({ ...item, name: normalizedName, quantity: n, note: note.trim(), unit });
  }
  return <form className="editor" onSubmit={save} onKeyDown={event => {
    if (event.key === 'Escape') onCancel();
  }} aria-label={`עריכת ${item.name}`}>
    <div className="edit-name">
      <label htmlFor="edit-name">שם הפריט</label>
      <input id="edit-name" maxLength={MAX_NAME} required dir="auto" value={name} aria-invalid={duplicate}
        aria-describedby={duplicate ? 'edit-name-error' : undefined} onChange={event => setName(event.target.value)}/>
      {duplicate && <p className="edit-error" id="edit-name-error">כבר יש פריט בשם הזה.</p>}
    </div>
    <div className="edit-grid">
      <div>
        <label htmlFor="edit-quantity">כמות</label>
        <div className="measure-controls">
          <div className={`stepper ${unit === 'kg' ? 'weight-stepper' : ''}`} dir="ltr">
            <button type="button" className="quiet" aria-label="הפחתת כמות" disabled={!quantityValid || n <= min} onClick={() => adjust(unit === 'kg' ? -.1 : -1)}><Icon name="minus" size={15}/></button>
            <input id="edit-quantity" dir="ltr" type="text" inputMode={unit === 'kg' ? 'decimal' : 'numeric'} maxLength={unit === 'kg' || quantity.includes('.') ? 7 : 3} required value={quantity}
              aria-describedby={!quantityValid && quantity ? 'edit-quantity-error' : undefined}
              onChange={event => setQuantity(event.target.value.replace(/,/g, '.').replace(unit === 'kg' ? /[^0-9.]/g : /[^0-9]/g, ''))}/>
            <button type="button" className="quiet" aria-label="הגדלת כמות" disabled={!quantityValid || n >= MAX_QUANTITY} onClick={() => adjust(unit === 'kg' ? .1 : 1)}><Icon name="plus" size={15}/></button>
          </div>
          <div className="unit-toggle" role="group" aria-label="יחידת מידה">
            <button type="button" aria-pressed={unit === 'each'} onClick={() => setUnit('each')}>יח׳</button>
            <button type="button" aria-pressed={unit === 'kg'} onClick={() => setUnit('kg')}>ק״ג</button>
          </div>
        </div>
        {!quantityValid && quantity && <p className="edit-error" id="edit-quantity-error">{unit === 'kg' ? 'יש להזין משקל בין 0.001 ל־999.' : 'יש להזין מספר שלם בין 1 ל־999.'}</p>}
      </div>
      <div className="note-field">
        <label htmlFor="edit-note">הערה</label>
        <input id="edit-note" maxLength={MAX_NOTE} placeholder="למשל: רק אם יש במבצע" dir={note ? 'auto' : 'rtl'} value={note} onChange={event => setNote(event.target.value)}/>
      </div>
    </div>
    <div className="edit-actions">
      <button className="primary" type="submit" disabled={!valid}>שמירה</button>
      <button className="quiet" type="button" onClick={onCancel}>ביטול</button>
      {scope === 'active' && <button className="quiet remove-item" type="button" onClick={onRemove}>הסרה מהרשימה</button>}
      <button className="quiet delete" type="button" onClick={onDelete}>מחיקה</button>
    </div>
  </form>;
}

function ItemRow({ scope, onLongPress, children }: { scope: Scope; onLongPress: () => void; children: ReactNode }) {
  const gestures = useLongPress(onLongPress);
  return <div className={scope === 'active' ? 'item-line' : 'history-line'} {...gestures}>{children}</div>;
}

export default function App({ list, dispatch, storageProblem, device, message, account }: {
  list: VisibleList; dispatch: (action: Action) => void; storageProblem: boolean; device?: string; message?: ReactNode; account?: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [showChoices, setShowChoices] = useState(false);
  const [choiceIndex, setChoiceIndex] = useState(-1);
  const [editing, setEditing] = useState<Editor | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const dialogElement = useRef<HTMLDialogElement>(null);
  const [highlight, setHighlight] = useState('');
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const rows = useRef(new Map<string, HTMLLIElement>());
  const input = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterEdit = useRef<Editor | null>(null);
  const focusNewEditor = useRef(false);
  const queryName = nameKey(query);
  const activeMatch = list.active.find(item => item.name === queryName);
  const historyMatch = list.history.find(item => item.name === queryName);
  const activeNames = new Set(list.active.map(item => item.name));
  const reusable = list.history.filter(entry => !activeNames.has(entry.name));
  const names = new Set([...activeNames, ...reusable.map(entry => entry.name)]);
  const choices: Choice[] = queryName ? [
    activeMatch ? { type: 'active', name: activeMatch.name, quantity: activeMatch.quantity } :
      { type: historyMatch ? 'history' : 'new', name: queryName },
    ...list.active.filter(item => item.name !== queryName && nameMatches(item.name, queryName)).slice(0, 4)
      .map(item => ({ type: 'active' as const, name: item.name, quantity: item.quantity })),
    ...reusable.filter(item => item.name !== queryName && nameMatches(item.name, queryName)).slice(0, 4)
      .map(item => ({ type: 'history' as const, name: item.name })),
  ].slice(0, 6) as Choice[] : [];
  const dropdown = showChoices && choices.length > 0;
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
      rows.current.get(`${target.scope}:${target.name}`)?.querySelector<HTMLButtonElement>('.item-edit')?.focus();
      focusAfterEdit.current = null;
    }
  }, [editing]);

  function choose(choice: Choice, fromHistory = false, allowSeparate = false) {
    const name = choice.name;
    if (choice.type === 'new' && !allowSeparate && !names.has(name)) {
      const near = likelyDuplicate(name, [...names]);
      if (near) {
        setDialog({ kind: 'near', choice, existing: near, inHistory: !activeNames.has(near) });
        setShowChoices(false); setChoiceIndex(-1);
        return;
      }
    }
    setQuery(''); setShowChoices(false); setChoiceIndex(-1);
    const existing = list.active.some(item => item.name === name);
    if (existing) {
      const row = rows.current.get(`active:${name}`);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
      setHighlight(name);
      setAnnouncement(`${name} כבר ברשימה`);
      return;
    }
    dispatch({ kind: 'add', name });
    setAnnouncement(choice.type === 'history' ? `${name} חזר לרשימה` : `${name} נוסף לרשימה`);
    if (fromHistory) {
      listHeading.current?.focus({ preventScroll: true });
      listHeading.current?.scrollIntoView({ block: 'nearest' });
      setHighlight(name);
    } else {
      input.current?.focus({ preventScroll: true });
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const choice = choices[0];
    if (choice) choose(choice);
  }

  function inputKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && dropdown && choiceIndex >= 0) {
      event.preventDefault();
      const choice = choices[choiceIndex];
      if (choice) choose(choice);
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
    focusNewEditor.current = true;
    setEditing({ name: item.name, generation: item.generation, scope });
  }

  function saveEdit(from: VisibleItem, updated: VisibleItem, scope: Scope, allowSeparate = false) {
    if (!isEditing(from, scope)) return;
    if (from.name !== updated.name && !allowSeparate) {
      const near = likelyDuplicate(updated.name, [...names].filter(name => name !== from.name));
      if (near) { setDialog({ kind: 'rename', from, updated, scope, existing: near }); return; }
    }
    dispatch({ kind: 'edit', name: from.name, scope, details: updated, expected: from.generation });
    closeEditor(updated.name);
    setAnnouncement(`השינויים בפריט ${updated.name} נשמרו`);
  }

  function editForm(item: VisibleItem, scope: Scope) {
    return <EditItem item={item} scope={scope} existing={names} onCancel={() => closeEditor()}
      onSave={updated => saveEdit(item, updated, scope)}
      onRemove={scope === 'active' ? () => remove(item, false) : undefined}
      onDelete={() => setDialog({ kind: 'delete', item, scope })}/>;
  }

  function rowEditButton(item: VisibleItem, scope: Scope) {
    const open = isEditing(item, scope);
    return <button className="item-edit quiet" type="button" data-row-control aria-label={`עריכת ${item.name}`} aria-expanded={open}
      onClick={() => { if (open) closeEditor(); else openEditor(item, scope); }}><Icon name={open ? 'close' : 'edit'} size={18}/></button>;
  }

  function remove(item: VisibleItem, bought: boolean) {
    if (editing?.name === item.name) setEditing(null);
    listHeading.current?.focus({ preventScroll: true });
    if (bought) {
      dispatch({ kind: 'buy', name: item.name, expected: item.generation });
      setUndo(null);
      setAnnouncement(`${item.name} הועבר לקניות קודמות`);
      return;
    }
    const position = list.active.findIndex(row => row.name === item.name);
    const removal = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    dispatch({ kind: 'remove', name: item.name, id: removal, expected: item.generation });
    setAnnouncement(`${item.name}: הוסר מהרשימה`);
    setUndo({ kind: 'undo', name: item.name, removal, position, item });
  }

  return <main className="shell">
    <header className="topbar">
      <Brand/>
      <div className="device"><span className="dot"/>{device ?? 'אב־טיפוס מקומי'}</div>
    </header>

    <section className="hero" aria-labelledby="title">
      <div className="hero-copy">
        <div className="hero-kicker"><span/> {device ? 'הרשימה שלנו' : 'הרשימה שלי'}</div>
        <h1 id="title">רשימת הקניות</h1>
        <p>{list.active.length === 0 ? 'אין פריטים לקנייה' : list.active.length === 1 ? 'פריט אחד לקנייה' : <><bdi dir="ltr">{list.active.length}</bdi> פריטים לקנייה</>}</p>
      </div>
      <GroceryArt/>
    </section>

    {storageProblem && <p className="storage-warning" role="status">לא הצלחנו לשמור במכשיר. שינויים בדף הזה עלולים להיעלם בסגירה.</p>}
    {message}
    <div className="workspace">
      <section className="shopping" aria-labelledby="active-title">
        <div className="composer-wrap">
          <form className="composer" onSubmit={submit} onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) { setShowChoices(false); setChoiceIndex(-1); }
          }}>
            <label className="sr-only" htmlFor="item-entry">שם פריט</label>
            <input id="item-entry" ref={input} className="add-input" role="combobox" aria-autocomplete="list"
              aria-expanded={dropdown} aria-controls={dropdown ? 'item-matches' : undefined}
              aria-activedescendant={dropdown && choiceIndex >= 0 ? `choice-${choiceIndex}` : undefined}
              type="text" dir={query ? 'auto' : 'rtl'} autoComplete="off" enterKeyHint="go" maxLength={MAX_NAME}
              placeholder="מה צריך לקנות?" value={query} onFocus={() => setShowChoices(true)} onKeyDown={inputKeys}
              onChange={event => { setQuery(event.target.value); setShowChoices(true); setChoiceIndex(-1); }}/>
            <button className="primary add-button" type="submit" aria-label={activeMatch ? 'מעבר לפריט הקיים' : historyMatch ? 'החזרה לרשימה' : 'הוספת פריט'}>
              <Icon name={activeMatch ? 'arrow' : historyMatch ? 'history' : 'plus'} size={20}/>
              <span>{activeMatch ? 'מעבר' : historyMatch ? 'החזרה' : 'הוספה'}</span>
            </button>
            {dropdown && <ul id="item-matches" className="choices" role="listbox" aria-label="הצעות לפריטים">
              {choices.map((choice, index) => <li key={`${choice.type}:${choice.name}`} id={`choice-${index}`} role="option"
                aria-selected={index === choiceIndex} onMouseDown={event => event.preventDefault()} onClick={() => choose(choice)}>
                <span className="choice-icon"><Icon name={choice.type === 'active' ? 'arrow' : choice.type === 'history' ? 'history' : 'plus'} size={18}/></span>
                <span><bdi>{choice.name}</bdi><small>{choice.type === 'active' ? <>כבר ברשימה · כמות <bdi dir="ltr">{choice.quantity}</bdi></> : choice.type === 'history' ? 'נקנה בעבר · החזרה לרשימה' : 'הוספת פריט חדש'}</small></span>
              </li>)}
            </ul>}
          </form>
        </div>

        <div className="section-title"><h2 id="active-title" ref={listHeading} tabIndex={-1}>לקנייה</h2><span className="counter" dir="ltr">{list.active.length}</span></div>
        {list.active.length === 0 ? <div className="empty"><Icon name="basket" size={28}/><strong>הרשימה ריקה</strong><span>אפשר להוסיף פריט חדש למעלה או להחזיר פריט מקנייה קודמת.</span></div> :
          <ul className="active-list" aria-label="פריטים לקנייה">
            {list.active.map(item => <li key={item.name} ref={node => { if (node) rows.current.set(`active:${item.name}`, node); else rows.current.delete(`active:${item.name}`); }}
              tabIndex={-1} className={`item ${highlight === item.name ? 'highlight' : ''}`} aria-label={`${item.name}, כמות ${item.quantity}${unitOf(item) === 'kg' ? ' ק״ג' : ''}`}>
              <ItemRow scope="active" onLongPress={() => { if (!isEditing(item, 'active')) openEditor(item, 'active'); }}>
                <button className="check-button" type="button" aria-label={`סימון ${item.name} כנקנה`} onClick={() => remove(item, true)}><span className="checkbox"><Icon name="check" size={14}/></span></button>
                <div className="item-text"><span><bdi className="item-name" dir="auto">{item.name}</bdi></span>{item.note && <span><bdi className="item-note" dir="auto">{item.note}</bdi></span>}</div>
                {unitOf(item) === 'kg' ? <span className="quantity weight" aria-label={`כמות ${item.quantity} ק״ג`}><bdi dir="ltr">{item.quantity}</bdi> ק״ג</span> :
                  <bdi className="quantity" aria-label={`כמות ${item.quantity}`}>×{item.quantity}</bdi>}
                {rowEditButton(item, 'active')}
              </ItemRow>
              {isEditing(item, 'active') && editForm(item, 'active')}
            </li>)}
          </ul>}
      </section>

      <section className="history" aria-labelledby="history-title">
        <div className="section-title history-title"><div className="history-icon"><Icon name="history" size={20}/></div><h2 id="history-title" ref={historyHeading} tabIndex={-1}>נקנו בעבר</h2><span className="counter" dir="ltr">{reusable.length}</span></div>
        <p className="history-hint">אפשר להחזיר לרשימה בלחיצה.</p>
        {reusable.length === 0 ? <p className="history-empty">אין כרגע פריטים להחזרה.</p> : <ul className="history-list" aria-label="פריטים שאפשר להחזיר">
          {(historyExpanded ? reusable : reusable.slice(0, 3)).map(record => {
            const item: VisibleItem = { ...restoreItem(record.name, record), generation: record.generation };
            return <li key={record.name} ref={node => { if (node) rows.current.set(`history:${item.name}`, node); else rows.current.delete(`history:${item.name}`); }}>
              <ItemRow scope="history" onLongPress={() => { if (!isEditing(item, 'history')) openEditor(item, 'history'); }}>
                <button className="reuse quiet" type="button" aria-label={`החזרת ${item.name} לרשימה`} onClick={() => choose({ type: 'history', name: item.name }, true)}>
                  <bdi dir="auto">{item.name}</bdi><Icon name="plus" size={18}/>
                </button>
                {rowEditButton(item, 'history')}
              </ItemRow>
              {isEditing(item, 'history') && editForm(item, 'history')}
            </li>;
          })}
        </ul>}
        {reusable.length > 3 && <button className="history-more quiet" type="button" aria-expanded={historyExpanded} onClick={() => {
          setHistoryExpanded(!historyExpanded);
          if (historyExpanded) {
            if (editing?.scope === 'history' && !reusable.slice(0, 3).some(item => item.name === editing.name)) setEditing(null);
            historyHeading.current?.focus({ preventScroll: true });
          }
        }}>{historyExpanded ? 'הצגת פחות פריטים' : `הצגת כל ${reusable.length} הפריטים`} <Icon name="chevron" size={15}/></button>}
      </section>
    </div>

    <dialog className="decision-dialog" ref={dialogElement} aria-labelledby="decision-title" aria-describedby="decision-text" onCancel={event => { event.preventDefault(); closeDialog(); }}>
      {dialog?.kind === 'near' && <>
        <h2 id="decision-title">פריט דומה</h2>
        <p id="decision-text">{dialog.inHistory ? 'נקנה בעבר פריט בשם' : 'כבר יש ברשימה פריט בשם'} <bdi>{dialog.existing}</bdi>. להוסיף את <bdi>{dialog.choice.name}</bdi> כפריט נפרד?</p>
        <div className="decision-actions">
          <button className="primary initial-dialog-action" type="button" onClick={() => {
            closeDialog(); choose({ type: dialog.inHistory ? 'history' : 'active', name: dialog.existing }, dialog.inHistory, true);
          }}>{dialog.inHistory ? 'החזרת הפריט הקיים' : 'מעבר לפריט הקיים'}</button>
          <button className="quiet" type="button" onClick={() => { closeDialog(); choose(dialog.choice, false, true); }}>הוספת פריט נפרד</button>
          <button className="quiet" type="button" onClick={closeDialog}>ביטול</button>
        </div>
      </>}
      {dialog?.kind === 'rename' && <>
        <h2 id="decision-title">שם דומה</h2>
        <p id="decision-text">יש כבר פריט בשם <bdi>{dialog.existing}</bdi>. לשמור את השם <bdi>{dialog.updated.name}</bdi> בכל זאת?</p>
        <div className="decision-actions">
          <button className="quiet initial-dialog-action" type="button" onClick={closeDialog}>חזרה לעריכה</button>
          <button className="primary" type="button" onClick={() => { closeDialog(); saveEdit(dialog.from, dialog.updated, dialog.scope, true); }}>שמירה בשם נפרד</button>
        </div>
      </>}
      {dialog?.kind === 'delete' && <>
        <h2 id="decision-title">מחיקה לצמיתות?</h2>
        <p id="decision-text">הפריט <bdi>{dialog.item.name}</bdi> וכל הקניות הקודמות שלו יימחקו. אי אפשר לבטל.</p>
        <div className="decision-actions">
          <button className="quiet initial-dialog-action" type="button" onClick={closeDialog}>ביטול</button>
          <button className="primary danger" type="button" onClick={() => {
            dispatch({ kind: 'delete', name: dialog.item.name, scope: dialog.scope, expected: dialog.item.generation });
            closeDialog(); setEditing(null); setUndo(null);
            (dialog.scope === 'history' ? historyHeading : listHeading).current?.focus();
            setAnnouncement(`${dialog.item.name} נמחק לצמיתות`);
          }}>מחיקה לצמיתות</button>
        </div>
      </>}
    </dialog>
    {account ?? <footer><Icon name="local" size={17}/> הנתונים נשמרים בדפדפן הזה בלבד.</footer>}
    <p className="sr-only" role="status">{announcement}</p>
    {undo && <div className="toast"><span><bdi>{undo.name}</bdi>: הוסר מהרשימה</span><button type="button" onClick={() => {
      if (list.active.some(item => item.name === undo.name)) setAnnouncement('הפריט כבר נמצא ברשימה');
      else { dispatch(undo); setAnnouncement('הפעולה בוטלה'); }
      setUndo(null);
      listHeading.current?.focus({ preventScroll: true });
    }}>ביטול</button></div>}
  </main>;
}
