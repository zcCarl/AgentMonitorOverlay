import { useEffect, useState } from "react";

export const WORKBENCH_MODE = "amo.layout.mode";

/** The sidebar's foot, where the app bar's own buttons go in the workbench (shell/TopBar.tsx). */
export const WORKBENCH_SIDE_ACTIONS = "wb-side-actions";
/** Sent by the workbench when its sidebar's foot comes or goes. */
export const WORKBENCH_SIDE_ACTIONS_EVENT = "amo:workbench-side-actions";

/** The sidebar's foot while the workbench shows it, else null. */
export function useWorkbenchSideActions(on: boolean): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!on) {
      setHost(null);
      return;
    }
    const find = () => setHost(document.getElementById(WORKBENCH_SIDE_ACTIONS));
    find();
    window.addEventListener(WORKBENCH_SIDE_ACTIONS_EVENT, find);
    return () => window.removeEventListener(WORKBENCH_SIDE_ACTIONS_EVENT, find);
  }, [on]);
  return host;
}
