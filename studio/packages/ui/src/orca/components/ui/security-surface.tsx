// Ported from Orca src/renderer/src/components/ui/security-surface.tsx at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
import type React from 'react'
import * as Slot from 'radix-ui/slot'

/** Host-owned tokens a plugin theme cannot restyle; see `.plugin-security-chrome` in main.css. */
export const SECURITY_SURFACE_CLASS = 'plugin-security-chrome'

/** Apply host-owned tokens to non-dialog trust decisions; dialogs use surface="security". */
export function SecuritySurface({ children }: { children: React.ReactElement }): React.JSX.Element {
  return (
    <Slot.Root data-slot="security-surface" className={SECURITY_SURFACE_CLASS}>
      {children}
    </Slot.Root>
  )
}
