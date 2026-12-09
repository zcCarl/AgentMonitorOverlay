// Ported from Orca src/renderer/src/lib/wheel-scroll-delta.ts at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
export function getWheelScrollDeltaY(
  event: Pick<WheelEvent, 'deltaMode' | 'deltaY'>,
  pageHeight: number
): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return event.deltaY * 16
  }
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return event.deltaY * pageHeight
  }
  return event.deltaY
}
