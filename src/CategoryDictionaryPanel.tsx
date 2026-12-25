import { CategoryIcon } from './CategoryIcon';
import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from './art';
import { categorize, categoryKey, categoryLabel, departmentOrder, dictionarySize } from './categoryDictionary';
import type { Department } from './categoryDictionary';
import type { useCategories } from './data/categories';
import { useLocale } from './i18n/locale';
import { MAX_NAME } from './model';

const text = {
  he: { title:'קטגוריות', hint:'לכל פריט יש אייקון לפי הקטגוריה שלו. שיוך שתשמרו חל רק אצלכם.', name:'שם הפריט', placeholder:'למשל: טחינה', field:'קטגוריה אישית', choose:'בחרו קטגוריה', save:'שמירת שיוך אישי', reset:'הסרת שיוך אישי', current:'השיוך הנוכחי', personal:'שיוך אישי', base:'שיוך מובנה', flexible:'התאמה גמישה', unknown:'ללא שיוך אוטומטי', defaults:'ההתאמות שלי', empty:'עוד אין התאמות אישיות.', saved:'השיוך האישי נשמר.', removed:'השיוך האישי הוסר.', failed:'לא הצלחנו לעדכן את השיוך. אפשר לנסות שוב.', loadFailed:'לא הצלחנו לטעון את ההתאמות שלך.', retry:'טעינה מחדש', loading:'טוען את ההתאמות שלך…', offline:'אפשר לעדכן את ההתאמות כשיש חיבור.', size:(count:number)=>`${count} שמות עם שיוך מובנה` },
  en: { title:'Categories', hint:'Each item has an icon for its category. Changes you save apply only to you.', name:'Item name', placeholder:'For example, tahini', field:'Personal category', choose:'Choose a category', save:'Save personal category', reset:'Remove personal category', current:'Current match', personal:'Personal match', base:'Built-in match', flexible:'Flexible match', unknown:'No automatic match', defaults:'My changes', empty:'No personal changes yet.', saved:'Personal category saved.', removed:'Personal category removed.', failed:'Could not update the category. Try again.', loadFailed:'Could not load your changes.', retry:'Reload', loading:'Loading your changes…', offline:'Connect to change your personal categories.', size:(count:number)=>`${count} terms with built-in matches` },
};
export const categoriesTitle = (language: 'he' | 'en') => text[language].title;

export function CategoryDictionaryPanel({ open, onClose, dictionary, startingName = '' }: {
  open: boolean; onClose: () => void; dictionary: ReturnType<typeof useCategories>; startingName?: string;
}) {
  const { language, messages } = useLocale();
  const t = text[language];
  const element = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const title = useId(), nameId = useId(), categoryId = useId();
  const [name,setName] = useState(startingName);
  const [selection,setSelection] = useState<Department | ''>('');
  const [notice,setNotice] = useState<'saved' | 'removed' | 'failed' | ''>('');
  const match = categorize(name,dictionary.entries);
  const key = categoryKey(name);
  const custom = dictionary.entries.get(key);
  const disabled = dictionary.busy || dictionary.status !== 'ready';

  useEffect(() => {
    if (!open) { if (element.current?.open) element.current.close(); return; }
    if (!element.current?.open) {
      setName(startingName);setSelection('');setNotice('');element.current?.showModal();input.current?.focus();
    }
  },[open,startingName]);

  const pick = (value: string) => { setName(value);setSelection('');setNotice(''); };
  async function save(category: Department | null) {
    const ok = await dictionary.save(name,category);
    setNotice(!ok ? 'failed' : category ? 'saved' : 'removed');
    if (ok) setSelection('');
  }
  return <dialog className="category-dialog" ref={element} aria-labelledby={title} onClose={onClose}>
    <header className="category-head">
      <div><div className="category-kicker">{t.size(dictionarySize)}</div><h2 id={title}>{t.title}</h2></div>
      <button className="quiet category-close" type="button" aria-label={messages.close} onClick={() => element.current?.close()}><Icon name="close" size={21}/></button>
    </header>
    <p className="category-hint">{t.hint}</p>
    {dictionary.status === 'offline' && <p role="status">{t.offline}</p>}
    {dictionary.status === 'loading' && <p role="status">{t.loading}</p>}
    {dictionary.status === 'failed' && <p role="status">{t.loadFailed} <button type="button" className="quiet" onClick={dictionary.reload}>{t.retry}</button></p>}
    <form className="category-form" onSubmit={event => { event.preventDefault(); if (key && selection) void save(selection); }}>
      <label htmlFor={nameId}>{t.name}</label>
      <input ref={input} id={nameId} maxLength={MAX_NAME} dir="auto" value={name} placeholder={t.placeholder} onChange={event => pick(event.target.value)}/>
      {key && <div className="category-result" data-source={match.source}>
        <div><span>{t.current}</span><strong className="category-with-icon"><CategoryIcon category={match.category}/>{categoryLabel(match.category,language)}</strong></div>
        <span className="category-badge">{t[match.source]}</span>
      </div>}
      <label htmlFor={categoryId}>{t.field}</label>
      <select id={categoryId} value={selection} disabled={disabled || !key} onChange={event => {setSelection(event.target.value as Department | '');setNotice('');}}>
        <option value="">{t.choose}</option>
        {departmentOrder.map(dept=><option key={dept} value={dept}>{categoryLabel(dept,language)}</option>)}
      </select>
      <div className="category-actions">
        <button type="submit" className="primary" disabled={disabled || !key || !selection}>{t.save}</button>
        {custom && <button className="quiet" type="button" disabled={disabled} onClick={() => void save(null)}>{t.reset}</button>}
      </div>
      {notice && <p role="status" className="category-notice">{t[notice]}</p>}
    </form>
    <section className="category-personal" aria-label={t.defaults}>
      <h3>{t.defaults}</h3>
      {dictionary.entries.size ? <ul>{[...dictionary.entries.values()].sort((a,b)=>a.name.localeCompare(b.name,language)).map(entry =>
        <li key={entry.key}><button type="button" className="quiet" onClick={() => {pick(entry.name);input.current?.focus();}}><bdi>{entry.name}</bdi><small className="category-with-icon"><CategoryIcon category={entry.category}/>{categoryLabel(entry.category,language)}</small></button></li>)}</ul> : <p>{t.empty}</p>}
    </section>
  </dialog>;
}
