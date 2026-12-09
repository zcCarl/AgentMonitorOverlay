// Ported from Orca src/renderer/src/lib/class-names.ts at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Unregistered, tailwind-merge reads the theme's extra text steps as colors and drops them.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ['2xs', '3xs', 'chat-code', 'settings-detail'] } }
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
