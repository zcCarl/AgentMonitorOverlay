// Ported from Orca src/renderer/src/components/ui/menu-item-closing-focus.ts at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
import type * as React from 'react'

/** Items remain mounted during dismissal animation; cancel Radix focus handling so they cannot steal focus from the opened surface. */
export function keepFocusWhileMenuCloses(
  handler: React.PointerEventHandler<HTMLDivElement> | undefined
): React.PointerEventHandler<HTMLDivElement> {
  return (event) => {
    handler?.(event)
    if (event.currentTarget.closest('[role="menu"]')?.getAttribute('data-state') === 'closed') {
      event.preventDefault()
    }
  }
}
