import type { RemoteItemsAnswer, SessionItem } from "@amo-studio/protocol";
import { itemForPeer } from "./files.js";

/** Biggest piece of items one answer carries (the server passes frames up to 1 MB). */
const ITEMS_BYTES = 600_000;
const ITEMS_MAX = 400;
/** An item bigger than this goes with its long texts cut. */
const ITEM_BYTES = 300_000;
const CUT = 40_000;

/** An item small enough for one frame: its long texts cut, saying so. */
export function fitItem(item: SessionItem): SessionItem {
  if (Buffer.byteLength(JSON.stringify(item)) <= ITEM_BYTES) return item;
  const cut = (s: unknown) => (typeof s === "string" && s.length > CUT ? `${s.slice(0, CUT)}\n…（太长，远程只传了前面一部分）` : s);
  const out = { ...item } as Record<string, unknown>;
  for (const k of ["markdown", "text", "detail", "input", "output", "summary", "message"]) if (k in out) out[k] = cut(out[k]);
  if (Array.isArray(out.files)) out.files = (out.files as Array<Record<string, unknown>>).map((f) => ({ ...f, diff: cut(f.diff) }));
  return out as unknown as SessionItem;
}

export function itemsForPeer(items: readonly SessionItem[], root: string | null): RemoteItemsAnswer {
  const out: SessionItem[] = [];
  let bytes = 0;
  for (const it of items) {
    const fitted = itemForPeer(fitItem(it), root);
    const n = Buffer.byteLength(JSON.stringify(fitted));
    if (out.length && (bytes + n > ITEMS_BYTES || out.length >= ITEMS_MAX)) return { items: out, more: true };
    out.push(fitted);
    bytes += n;
  }
  return { items: out, more: false };
}
