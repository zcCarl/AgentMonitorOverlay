// Ported from Orca src/renderer/src/components/ui/portal-container-context.ts at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
import { createContext, useContext } from 'react'

export const PortalContainerContext = createContext<HTMLElement | null | undefined>(undefined)

export function usePortalContainer(portalContainer?: HTMLElement | null) {
  const inheritedContainer = useContext(PortalContainerContext)
  return portalContainer === undefined ? inheritedContainer : portalContainer
}
