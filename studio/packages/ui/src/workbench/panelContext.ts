import { createContext } from "react";

// Other Studio windows have one foreground conversation and retain their existing behavior.
export const WorkbenchPanelContext = createContext<boolean | null>(null);
