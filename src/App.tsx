import { useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { GroceryArt, Icon } from './art';
import { Brand } from './Brand';
import { loadList, markBought, MAX_NAME, MAX_NOTE, MAX_QUANTITY, nameKey, nameMatches, newItem, pastSuggestions, STORAGE_KEY } from './model';
import type { History, Item, List } from './model';

type Choice = { type: 'active' | 'history' | 'new'; name: string; quantity?: number };
type Undo = { name: string; status: string; apply: (list: List) => List | null };

function EditItem({ item, history, onSave, onCancel, onDelete }: {
  item: Item; history?: History; onSave: (item: Item) => void; onCancel: () => void; onDelete: () => void;
}) {
  const [quantity, setQuantity] = useState(String(item.quantity));
  const [note, setNote] = useState(item.note);
  const suggestions = pastSuggestions(history);
  const n = Number(quantity);
  const valid = quantity !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_QUANTITY;
  function save(event: FormEvent) {
    event.preventDefault();
    if (valid) onSave({ ...item, quantity: n, note: note.trim() });
  }
  return <form className="editor" onSubmit={save} onKeyDown={event => {
    if (event.key === 'Escape') onCancel();
  }} aria-label={`עריכת ${item.name}`}>
    <div className="edit-grid">
      <div>
        <label htmlFor="edit-quantity">כמות</label>
        <div className="stepper" dir="ltr">
          <button type="button" className="quiet" aria-label="הפחתת כמות" disabled={!valid || n <= 1} onClick={() => setQuantity(String(n - 1))}><Icon name="minus" size={15}/></button>
          <input id="edit-quantity" dir="ltr" type="text" inputMode="numeric" maxLength={3} pattern="[0-9]+" required value={quantity}
            onChange={event => setQuantity(event.target.value.replace(/[^0-9]/g, ''))}/>
          <button type="button" className="quiet" aria-label="הגדלת כמות" disabled={!valid || n >= MAX_QUANTITY} onClick={() => setQuantity(String(n + 1))}><Icon name="plus" size={15}/></button>
        </div>
      </div>
      <div className="note-field">
        <label htmlFor="edit-note">הערה</label>
        <input id="edit-note" maxLength={MAX_NOTE} placeholder="למשל: רק אם יש במבצע" dir={note ? 'auto' : 'rtl'} value={note} onChange={event => setNote(event.target.value)}/>
      </div>
    </div>
    {((suggestions.quantity && suggestions.quantity !== n) || (suggestions.note && suggestions.note !== note)) && <div className="suggested-fields">
      <span className="muted">מקניות קודמות:</span>
      {suggestions.quantity && suggestions.quantity !== n && <button className="chip" type="button" onClick={() => setQuantity(String(suggestions.quantity))}>כמות <bdi dir="ltr">{suggestions.quantity}</bdi></button>}
      {suggestions.note && suggestions.note !== note && <button className="chip" type="button" onClick={() => setNote(suggestions.note!)}>הערה: <bdi>{suggestions.note}</bdi></button>}
    </div>}
    <div className="edit-actions">
      <button className="primary" type="submit" disabled={!valid}>שמירה</button>
      <button className="quiet" type="button" onClick={onCancel}>ביטול</button>
      <button className="quiet delete" type="button" onClick={onDelete}>הסרה מהרשימה</button>
    </div>
  </form>;
}

export default function App() {
  const [initial] = useState(loadList);
  const [list, setList] = useState(initial.list);
  const [storageProblem, setStorageProblem] = useState(initial.problem);
  const [query, setQuery] = useState('');
  const [showChoices, setShowChoices] = useState(false);
  const [choiceIndex, setChoiceIndex] = useState(-1);
  const [editing, setEditing] = useState<string | null>(null);
  const [highlight, setHighlight] = useState('');
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const rows = useRef(new Map<string, HTMLLIElement>());
  const input = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterEdit = useRef<string | null>(null);
  const focusNewEditor = useRef(false);
  const queryName = nameKey(query);
  const activeMatch = list.active.find(item => item.name === queryName);
  const historyMatch = list.history.find(item => item.name === queryName);
  const activeNames = new Set(list.active.map(item => item.name));
  const reusable = list.history.filter(entry => !activeNames.has(entry.name));
  const choices: Choice[] = queryName ? [
    activeMatch ? { type: 'active', name: activeMatch.name, quantity: activeMatch.quantity } :
      { type: historyMatch ? 'history' : 'new', name: queryName },
    ...list.active.filter(item => item.name !== queryName && nameMatches(item.name, queryName)).slice(0, 4)
      .map(item => ({ type: 'active' as const, name: item.name, quantity: item.quantity })),
    ...reusable.filter(item => item.name !== queryName && nameMatches(item.name, queryName)).slice(0, 4)
      .map(item => ({ type: 'history' as const, name: item.name })),
  ].slice(0, 6) as Choice[] : [];
  const dropdown = showChoices && choices.length > 0;

  useEffect(() => {
    if (initial.problem) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); setStorageProblem(false); }
    catch { setStorageProblem(true); }
  }, [list, initial.problem]);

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
      rows.current.get(focusAfterEdit.current)?.querySelector<HTMLButtonElement>('.item-edit')?.focus();
      focusAfterEdit.current = null;
    }
  }, [editing]);

  function choose(choice: Choice, fromHistory = false) {
    setQuery(''); setShowChoices(false); setChoiceIndex(-1);
    const name = choice.name;
    const existing = list.active.some(item => item.name === name);
    if (existing) {
      const row = rows.current.get(name);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
      setHighlight(name);
      setAnnouncement(`${name} כבר ברשימה`);
      return;
    }
    setList(current => current.active.some(item => item.name === name) ? current :
      { ...current, active: [newItem(name), ...current.active] });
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

  function closeEditor() {
    focusAfterEdit.current = editing;
    setEditing(null);
  }

  function remove(item: Item, bought: boolean) {
    const position = list.active.findIndex(row => row.name === item.name);
    const oldHistory = list.history.find(entry => entry.name === item.name);
    const oldPosition = list.history.findIndex(entry => entry.name === item.name);
    const next = bought ? markBought(list, item) : { ...list, active: list.active.filter(row => row.name !== item.name) };
    const checkedEntry = bought ? next.history[0] : undefined;
    setList(next);
    if (editing === item.name) setEditing(null);
    listHeading.current?.focus({ preventScroll: true });
    const status = bought ? 'סומן כנקנה' : 'הוסר מהרשימה';
    setAnnouncement(`${item.name}: ${status}`);
    setUndo({ name: item.name, status, apply: current => {
      if (current.active.some(row => row.name === item.name)) return null;
      const active = current.active.slice();
      active.splice(position, 0, item);
      const history = current.history.slice();
      if (bought && history.find(entry => entry.name === item.name) === checkedEntry) {
        history.splice(history.findIndex(entry => entry.name === item.name), 1);
        if (oldHistory) history.splice(oldPosition, 0, oldHistory);
      }
      return { active, history };
    }});
  }

  return <main className="shell">
    <header className="topbar">
      <Brand/>
      <div className="device"><span className="dot"/>אב־טיפוס מקומי</div>
    </header>

    <section className="hero" aria-labelledby="title">
      <div className="hero-copy">
        <div className="hero-kicker"><span/> הרשימה שלי</div>
        <h1 id="title">רשימת הקניות</h1>
        <p>{list.active.length === 0 ? 'אין פריטים לקנייה' : list.active.length === 1 ? 'פריט אחד לקנייה' : <><bdi dir="ltr">{list.active.length}</bdi> פריטים לקנייה</>}</p>
      </div>
      <GroceryArt/>
    </section>

    {storageProblem && <p className="storage-warning" role="status">לא הצלחנו לשמור במכשיר. שינויים בדף הזה עלולים להיעלם בסגירה.</p>}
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
          <p className="composer-hint">אפשר להקליד גם שם של פריט שכבר קנית.</p>
        </div>

        <div className="section-title"><h2 id="active-title" ref={listHeading} tabIndex={-1}>לקנייה</h2><span className="counter" dir="ltr">{list.active.length}</span></div>
        {list.active.length === 0 ? <div className="empty"><Icon name="basket" size={28}/><strong>הרשימה ריקה</strong><span>אפשר להוסיף פריט חדש למעלה או להחזיר פריט מקנייה קודמת.</span></div> :
          <ul className="active-list" aria-label="פריטים לקנייה">
            {list.active.map(item => <li key={item.name} ref={node => { if (node) rows.current.set(item.name, node); else rows.current.delete(item.name); }}
              tabIndex={-1} className={`item ${highlight === item.name ? 'highlight' : ''}`} aria-label={`${item.name}, כמות ${item.quantity}`}>
              <div className="item-line">
                <button className="check-button" type="button" aria-label={`סימון ${item.name} כנקנה`} onClick={() => remove(item, true)}><span className="checkbox"><Icon name="check" size={14}/></span></button>
                <div className="item-text"><span><bdi className="item-name" dir="auto">{item.name}</bdi></span>{item.note && <span><bdi className="item-note" dir="auto">{item.note}</bdi></span>}</div>
                <bdi className="quantity" aria-label={`כמות ${item.quantity}`}>×{item.quantity}</bdi>
                <button className="item-edit quiet" type="button" aria-label={`עריכת ${item.name}`} aria-expanded={editing === item.name}
                  onClick={() => { if (editing === item.name) closeEditor(); else { focusNewEditor.current = true; setEditing(item.name); } }}><Icon name={editing === item.name ? 'close' : 'edit'} size={18}/></button>
              </div>
              {editing === item.name && <EditItem item={item} history={list.history.find(entry => entry.name === item.name)} onCancel={closeEditor}
                onSave={updated => { setList(current => ({ ...current, active: current.active.map(row => row.name === item.name ? updated : row) })); closeEditor(); setAnnouncement(`השינויים בפריט ${item.name} נשמרו`); }}
                onDelete={() => remove(item, false)}/>}
            </li>)}
          </ul>}
      </section>

      <section className="history" aria-labelledby="history-title">
        <div className="section-title history-title"><div className="history-icon"><Icon name="history" size={20}/></div><h2 id="history-title" ref={historyHeading} tabIndex={-1}>נקנו בעבר</h2><span className="counter" dir="ltr">{reusable.length}</span></div>
        <p className="history-hint">אפשר להחזיר לרשימה בלחיצה.</p>
        {reusable.length === 0 ? <p className="history-empty">אין כרגע פריטים להחזרה.</p> : <ul className="history-list" aria-label="פריטים שאפשר להחזיר">
          {(historyExpanded ? reusable : reusable.slice(0, 3)).map(entry => <li key={entry.name}>
            <bdi dir="auto">{entry.name}</bdi>
            <button className="reuse quiet" type="button" aria-label={`החזרת ${entry.name} לרשימה`} onClick={() => choose({ type: 'history', name: entry.name }, true)}><Icon name="plus" size={18}/></button>
          </li>)}
        </ul>}
        {reusable.length > 3 && <button className="history-more quiet" type="button" aria-expanded={historyExpanded} onClick={() => {
          setHistoryExpanded(!historyExpanded);
          if (historyExpanded) historyHeading.current?.focus({ preventScroll: true });
        }}>{historyExpanded ? 'הצגת פחות פריטים' : `הצגת כל ${reusable.length} הפריטים`} <Icon name="chevron" size={15}/></button>}
      </section>
    </div>

    <footer><Icon name="local" size={17}/> הנתונים נשמרים בדפדפן הזה בלבד.</footer>
    <p className="sr-only" role="status">{announcement}</p>
    {undo && <div className="toast"><span><bdi>{undo.name}</bdi>: {undo.status}</span><button type="button" onClick={() => {
      const restored = undo.apply(list);
      if (restored) { setList(restored); setAnnouncement('הפעולה בוטלה'); }
      else setAnnouncement('הפריט כבר נמצא ברשימה');
      setUndo(null);
      listHeading.current?.focus({ preventScroll: true });
    }}>ביטול</button></div>}
  </main>;
}
