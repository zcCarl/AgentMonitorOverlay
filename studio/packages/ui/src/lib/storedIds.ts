import { useCallback, useEffect, useState } from "react";
import { readStoredJson, writeStoredJson } from "./stored.js";

// A list of ids kept per machine in localStorage, followed across windows: what Focus pins and opens (2026-10-21), the
// sessions folded in a task's session tree (10-22).

export function readIds(key: string): string[] {
  const list = readStoredJson(key);
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

// The storage event only reaches other windows. In the workbench (2026-12-09) a page switched away from stays mounted,
// so the board must also hear what the task page beside it changed (a 已接手 dismissed there): this one does.
const SAME_WINDOW = "amo-stored-ids";
const writeIds = (key: string, ids: readonly string[]): void => {
  writeStoredJson(key, ids);
  window.dispatchEvent(new CustomEvent(SAME_WINDOW, { detail: key }));
};

/** A list of ids kept under `key`: whether one is in it, and putting it in or taking it out (first-come order). */
export function useStoredIds(key: string): { ids: readonly string[]; has(id: string): boolean; toggle(id: string): void; keepOnly(live: ReadonlySet<string>): void } {
  const [ids, setIds] = useState<string[]>(() => readIds(key));
  useEffect(() => {
    const reread = () => setIds((cur) => {
      const next = readIds(key);
      return next.length === cur.length && next.every((x, i) => x === cur[i]) ? cur : next;
    });
    const onStorage = (e: StorageEvent) => {
      if (e.key === key || e.key === null) reread();
    };
    const onSame = (e: Event) => {
      if ((e as CustomEvent<string>).detail === key) reread();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(SAME_WINDOW, onSame);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(SAME_WINDOW, onSame);
    };
  }, [key]);
  const update = useCallback(
    (f: (cur: string[]) => string[]) => {
      // Worked out from what is stored (another hook may have changed it since this one last read), written outside
      // the state updater: the event it sends sets other components' state.
      const cur = readIds(key);
      const next = f(cur);
      if (next.length === cur.length && next.every((x, i) => x === cur[i])) return;
      setIds(next);
      writeIds(key, next);
    },
    [key],
  );
  return {
    ids,
    has: (id) => ids.includes(id),
    toggle: (id) => update((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])),
    keepOnly: (live) => update((cur) => cur.filter((x) => live.has(x))),
  };
}
