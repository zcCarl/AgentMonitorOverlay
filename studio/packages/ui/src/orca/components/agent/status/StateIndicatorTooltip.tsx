// Ported from Orca src/renderer/src/components/agent/status/StateIndicatorTooltip.tsx at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
import type { ComponentProps, ReactElement } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

export const STATE_INDICATOR_TOOLTIP_DELAY_MS = 600
export type StateIndicatorTooltipSide = ComponentProps<typeof TooltipContent>['side']

export function StateIndicatorTooltip({
  label,
  side = 'top',
  children
}: {
  label: string | null
  side?: StateIndicatorTooltipSide
  children: ReactElement
}): React.JSX.Element {
  if (label === null) {
    return children
  }

  return (
    <Tooltip delayDuration={STATE_INDICATOR_TOOLTIP_DELAY_MS}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
