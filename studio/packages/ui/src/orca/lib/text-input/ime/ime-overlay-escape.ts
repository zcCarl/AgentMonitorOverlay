// Ported from Orca src/renderer/src/lib/text-input/ime/ime-overlay-escape.ts at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
import { isImeOwnedKeyboardEvent } from './ime-composition-keyboard-event'

/** Overlay dismissal runs in document capture, before a text field can stop propagation. */
export function handleImeOverlayEscape(
  event: KeyboardEvent,
  onEscapeKeyDown?: (event: KeyboardEvent) => void
): void {
  if (isImeOwnedKeyboardEvent(event)) {
    event.preventDefault()
    return
  }
  onEscapeKeyDown?.(event)
}
