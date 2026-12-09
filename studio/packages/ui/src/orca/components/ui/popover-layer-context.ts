// Ported from Orca src/renderer/src/components/ui/popover-layer-context.ts at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
import { createContext, useContext } from 'react'

/** True inside popover content: overlays opened from there must stack over the popover (z-[60]). */
export const PopoverLayerContext = createContext(false)

export function useInsidePopover(): boolean {
  return useContext(PopoverLayerContext)
}
