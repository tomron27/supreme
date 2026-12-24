import { useLayoutEffect, useRef, useState } from 'react';
import { useLocale } from './i18n/locale';
import { unitOf } from './model';
import type { Item } from './model';

export function ListExport({ title, active, bought, onClose }: {
  title?: string; active: Item[]; bought: Item[]; onClose: () => void;
}) {
  const { messages: t, direction } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const preview = useRef<HTMLTextAreaElement>(null);
  const [includeBought, setIncludeBought] = useState(false);
  const [message, setMessage] = useState<'copy' | 'select' | null>(null);
  const heading = title || t.shoppingList;
  const sections = [{ title: t.toBuy, items: active }, ...(includeBought ? [{ title: t.pastPurchases, items: bought }] : [])];
  const quantity = (item: Item) => unitOf(item) === 'kg' ? `${item.quantity} ${t.kg}` : `×${item.quantity}`;
  const textQuantity = (item: Item) => `${item.quantity} ${unitOf(item) === 'kg' ? t.kg : t.each}`;
  const text = [heading, ...sections.map(section => [section.title,
    ...section.items.map(item => `• ${item.name} | ${t.quantity}: ${textQuantity(item)}${item.note ? `\n  ${item.note.replace(/\r?\n/g, '\n  ')}` : ''}`),
    ...(section.items.length ? [] : [t.exportEmpty]),
  ].join('\n'))].join('\n\n');

  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  async function copy() {
    try { await navigator.clipboard.writeText(text); setMessage('copy'); }
    catch { preview.current?.focus(); preview.current?.select(); setMessage('select'); }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'supreme-list.txt';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  return <>
    <dialog ref={dialog} className="decision-dialog shopping-export" aria-labelledby="export-title" onClose={onClose}>
      <h2 id="export-title">{t.exportTitle}</h2>
      <p>{t.exportHint}</p>
      {bought.length > 0 && <label className="export-option">
        <input type="checkbox" checked={includeBought} onChange={event => { setIncludeBought(event.target.checked); setMessage(null); }}/>{t.exportIncludeBought}
      </label>}
      <textarea ref={preview} aria-label={t.exportPreview} dir={direction} readOnly value={text}/>
      <div className="decision-actions export-actions">
        <button className="primary" type="button" onClick={() => void copy()}>{t.exportCopy}</button>
        <button className="quiet" type="button" onClick={download}>{t.exportDownload}</button>
        <button className="quiet" type="button" onClick={() => window.print()}>{t.exportPrint}</button>
        <button className="quiet" type="button" onClick={() => dialog.current?.close()}>{t.exportClose}</button>
      </div>
      <p className="export-feedback" role="status">{message === 'copy' ? t.exportCopied : message === 'select' ? t.exportCopyManually : ''}</p>
    </dialog>
    <article className="shopping-print" aria-hidden="true">
      <h1><bdi dir="auto">{heading}</bdi></h1>
      {sections.map(section => <section key={section.title}>
        <h2>{section.title}</h2>
        {section.items.length ? <ul>{section.items.map(item => <li key={item.name}>
          <div><bdi dir="auto">{item.name}</bdi> <bdi className="print-quantity">{quantity(item)}</bdi></div>
          {item.note && <p dir="auto">{item.note}</p>}
        </li>)}</ul> : <p>{t.exportEmpty}</p>}
      </section>)}
    </article>
  </>;
}
