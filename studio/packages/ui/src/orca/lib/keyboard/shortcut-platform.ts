// Ported from Orca src/renderer/src/lib/keyboard/shortcut-platform.ts at 15cbff3 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD_PARTY_NOTICES.md).
export function getShortcutPlatform(): NodeJS.Platform {
  if (navigator.userAgent.includes('Mac')) {
    return 'darwin'
  }
  return navigator.userAgent.includes('Windows') ? 'win32' : 'linux'
}
