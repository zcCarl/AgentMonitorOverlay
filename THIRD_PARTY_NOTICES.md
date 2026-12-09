# Third-Party Notices

AMO is distributed under the MIT License. It also uses third-party software under each component's own license. AMO's license does not replace or modify those licenses.

This file summarizes the principal components used by the current Windows application and development toolchain. Exact versions are recorded in `overlay/package-lock.json`, `overlay/src-tauri/Cargo.lock`, and `broker/assets/obsidian/md-anno-tools/package-lock.json`.

## Runtime And Application Components

| Component | Project | License |
| --- | --- | --- |
| Node.js | <https://nodejs.org/> | MIT and bundled third-party notices |
| npm CLI | <https://github.com/npm/cli> | Artistic-2.0 |
| Tauri | <https://tauri.app/> | Apache-2.0 OR MIT |
| React and React DOM | <https://react.dev/> | MIT |
| Lucide | <https://lucide.dev/> | ISC |
| node-pty | <https://github.com/microsoft/node-pty> | MIT |
| xterm.js and the Fit addon | <https://github.com/xtermjs/xterm.js> | MIT |
| Orca (the Studio workbench's palette, sizes, layout and model icon code at 15cbff3; Copyright (c) 2026 Lovecast Inc.) | <https://github.com/stablyai/orca> | MIT |
| Lobe Icons (model-family SVGs from `@lobehub/icons-static-svg` 1.107.0; Copyright (c) 2023 LobeHub) | <https://github.com/lobehub/lobe-icons> | MIT |
| Geist font (via @fontsource-variable/geist) | <https://github.com/vercel/geist-font> | SIL Open Font License 1.1 |
| Rust `windows` / `windows-sys` crates | <https://github.com/microsoft/windows-rs> | Apache-2.0 OR MIT |
| Tauri Notification plugin | <https://github.com/tauri-apps/plugins-workspace> | Apache-2.0 OR MIT |
| Tauri Global Shortcut plugin | <https://github.com/tauri-apps/plugins-workspace> | Apache-2.0 OR MIT |

The Portable package includes a pinned Node.js executable for the bundled AMO Broker. The Node.js upstream license is copied as `runtime/NODE-LICENSE.txt`. DeepSeek Harness global installation and updates use the user's system npm and are not bundled into AMO.

## Obsidian Plugin Build Components

| Component | Project | License |
| --- | --- | --- |
| Obsidian API type package | <https://github.com/obsidianmd/obsidian-api> | MIT |
| esbuild | <https://esbuild.github.io/> | MIT |
| TypeScript | <https://www.typescriptlang.org/> | Apache-2.0 |

Obsidian itself is not bundled with AMO. Users install and operate it separately under Obsidian's own terms.

## Development Components

| Component | Project | License |
| --- | --- | --- |
| Vite | <https://vite.dev/> | MIT |
| SWC and Vite React SWC plugin | <https://swc.rs/> | Apache-2.0 |
| Tauri CLI | <https://tauri.app/> | Apache-2.0 OR MIT |

Development-only dependencies are not necessarily distributed in the Portable package. They remain covered by the licenses recorded in the package lockfiles and upstream distributions.

## Product Names And Trademarks

Codex, Claude, Obsidian, Zed, Windows, and other product names and marks belong to their respective owners. AMO uses these names only to describe optional interoperability. AMO is not affiliated with, endorsed by, or sponsored by those owners.

Third-party product artwork is not covered by AMO's MIT License. Provider artwork must pass the repository's redistribution audit before it can be included in a public release.

The Studio model icons are sourced from Orca at `15cbff3d8141537886b678987b01f1cf7e3e4944`. OpenAI and Claude's SVG paths come from `src/renderer/src/components/status-bar/accounts/provider-icons.tsx`. They are stored as standalone SVGs, with OpenAI's path used as a mask to follow the active theme. DeepSeek Harness uses the unmodified `src/shared/agent-icons/dsh.png`. The upstream code license is in `studio/packages/ui/public/third-party/orca-license.txt`.

Additional model-family artwork comes from Lobe Icons. The [asset inventory](studio/packages/ui/src/chat/model-icons/lobe/SOURCES.md) identifies the upstream file and digest for every imported SVG. The upstream license is in `studio/packages/ui/public/third-party/lobe-icons-license.txt`.

## Source And License Review

Before publishing a release, maintainers must:

1. build from the committed lockfiles;
2. review newly introduced direct and bundled dependencies;
3. preserve license or notice files required by bundled components;
4. resolve every open asset finding in `docs/third-party-audit.md`;
5. inspect the final Installer and Portable contents, not only the source tree.

Report a missing or incorrect attribution through the repository issue tracker.
