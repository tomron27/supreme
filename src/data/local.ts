import { useEffect, useState } from 'react';
import { loadList, STORAGE_KEY } from '../model';
import type { Action } from './list';
import { reduceLocal } from './list';

export function useLocalList() {
  const [initial] = useState(loadList);
  const [list, setList] = useState(initial.list);
  const [storageProblem, setStorageProblem] = useState(initial.problem);
  useEffect(() => {
    if (initial.problem) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); setStorageProblem(false); }
    catch { setStorageProblem(true); }
  }, [list, initial.problem]);
  return { list, storageProblem, dispatch: (action: Action) => setList(current => reduceLocal(current, action)) };
}
