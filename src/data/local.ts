import { useEffect, useState } from 'react';
import { loadList, STORAGE_KEY } from '../model';
import { demoLists } from '../i18n/demo';
import { useLocale } from '../i18n/locale';
import type { Action } from './list';
import { reduceLocal } from './list';

export function useLocalList() {
  const { language } = useLocale();
  const [initial] = useState(loadList);
  const [savedList, setSavedList] = useState(initial.list);
  const [storageProblem, setStorageProblem] = useState(initial.problem);
  // An untouched demo follows the UI language. Once used, its names and notes
  // are list data and never change when the interface changes language.
  const demo = demoLists[language];
  const list = savedList ?? demo;
  useEffect(() => {
    if (initial.problem || !savedList) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(savedList)); setStorageProblem(false); }
    catch { setStorageProblem(true); }
  }, [savedList, initial.problem]);
  return {
    list, storageProblem,
    preserveDemo: () => setSavedList(current => current ?? demo),
    dispatch: (action: Action) => setSavedList(current => reduceLocal(current ?? demo, action)),
  };
}
