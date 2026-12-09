// A small pixel robot (2026-10-15, S14-J): it pops up above Focus and dances while something needs the person, the
// first shape of a Focus desktop pet. Drawn on a 12×14 grid of 5px squares; the dance is CSS (steps()), two poses
// swapped in turn, so it is cheap and stops dead under prefers-reduced-motion. Later that evening: a light body with a
// dark outline (the dark one was hard to see), and moods — "alert": something needs the person; "calm" (green): only
// finished work to look at; "angry": left waiting too long, it flies about the screen (app/src/bot-window.ts).
// A second skin, 「看书的 Claude 娘」 (readerGirl.ts), is chosen in 设置 → 界面 (petSkin.ts); the robot stays the default.

import { useEffect, useRef, type Ref } from "react";
import type { PetSkin } from "./petSkin.js";
import { READER_FRAMES, READER_H, READER_W, readerFrame } from "./readerGirl.js";
import { mascotSrc, PET_FACE } from "./mascot.js";

export type BotMood = "alert" | "calm" | "angry";

const PX = 5;
type Cell = [x: number, y: number, w?: number, h?: number];

/** Grid rectangles of each part: x, y, width, height in cells. */
const HEAD: Cell[] = [[2, 2, 8, 5]];
const ANTENNA: Cell[] = [[5, 1, 2, 1]];
const BULB: Cell[] = [[5, 0, 2, 1]];
const EYES: Cell[] = [
  [4, 4],
  [7, 4],
];
const MOUTH: Cell[] = [[5, 5, 2, 1]];
/** Angry: a wide-open mouth, and a vein mark on the head. */
const SHOUT: Cell[] = [[4, 5, 4, 1]];
const VEIN: Cell[] = [
  [8, 2],
  [9, 3],
];
const BODY: Cell[] = [[3, 7, 6, 5]];
const CHEST: Cell[] = [[5, 9, 2, 1]];
const ARM_L_UP: Cell[] = [[1, 5, 2, 3]];
const ARM_L_DOWN: Cell[] = [[1, 8, 2, 3]];
const ARM_R_UP: Cell[] = [[9, 5, 2, 3]];
const ARM_R_DOWN: Cell[] = [[9, 8, 2, 3]];
const LEG_L: Cell[] = [[4, 12, 1, 2]];
const LEG_R: Cell[] = [[7, 12, 1, 2]];

function Pixels({ cells, className }: { cells: Cell[]; className: string }) {
  return (
    <g className={className}>
      {cells.map(([x, y, w = 1, h = 1]) => (
        <rect key={`${x},${y}`} x={x * PX} y={y * PX} width={w * PX} height={h * PX} />
      ))}
    </g>
  );
}

/** The robot itself, without the speech bubble. */
export function BotArt({ mood }: { mood: BotMood }) {
  const angry = mood === "angry";
  return (
    <svg className="pixel-bot-art overflow-visible [filter:drop-shadow(0_3px_4px_rgba(0,0,0,0.28))] [.pixel-bot:hover_&]:[transform:scale(1.08)] [.pixel-bot.angry_&]:[animation:bot-shake_0.18s_steps(2)_infinite] motion-reduce:[.pixel-bot.angry_&]:[animation:none] [.settings-pet-preview_&]:h-13 [.settings-pet-preview_&]:w-auto [.settings-pet-preview_&]:[animation:none]" width={12 * PX + 4} height={14 * PX + 4} viewBox={`-2 -2 ${12 * PX + 4} ${14 * PX + 4}`} shapeRendering="crispEdges" aria-hidden="true">
      <g className="bot-outline [filter:drop-shadow(1.5px_0_0_#1d232b)_drop-shadow(-1.5px_0_0_#1d232b)_drop-shadow(0_1.5px_0_#1d232b)_drop-shadow(0_-1.5px_0_#1d232b)]">
        <g className="bot-bob [animation:bot-bob_0.6s_steps(1)_infinite] motion-reduce:[animation:none]">
          <Pixels cells={BULB} className="bot-bulb [fill:var(--focus-alert)] [animation:bot-blink_0.6s_steps(1)_infinite] motion-reduce:[animation:none]" />
          <Pixels cells={ANTENNA} className="bot-metal [fill:#c3cad2]" />
          <Pixels cells={HEAD} className="bot-shell [fill:#f7f4ec] [.pixel-bot.angry_&]:[fill:#ffd8d0]" />
          <Pixels cells={EYES} className="bot-eye [fill:#1d232b]" />
          {angry ? (
            <>
              {/* Brows slanting down to the middle. */}
              <polygon className="bot-eye [fill:#1d232b]" points={`${3 * PX},${3 * PX} ${5 * PX},${3.5 * PX} ${5 * PX},${4 * PX} ${3 * PX},${3.5 * PX}`} />
              <polygon className="bot-eye [fill:#1d232b]" points={`${9 * PX},${3 * PX} ${7 * PX},${3.5 * PX} ${7 * PX},${4 * PX} ${9 * PX},${3.5 * PX}`} />
              <Pixels cells={SHOUT} className="bot-eye [fill:#1d232b]" />
              <Pixels cells={VEIN} className="bot-vein [fill:#e5484d]" />
            </>
          ) : (
            <Pixels cells={MOUTH} className="bot-eye [fill:#1d232b]" />
          )}
          <Pixels cells={BODY} className="bot-shell [fill:#f7f4ec] [.pixel-bot.angry_&]:[fill:#ffd8d0]" />
          <Pixels cells={CHEST} className="bot-bulb [fill:var(--focus-alert)] [animation:bot-blink_0.6s_steps(1)_infinite] motion-reduce:[animation:none]" />
          {/* Pose A: left arm up, right arm down; pose B the other way round. */}
          <Pixels cells={ARM_L_UP} className="bot-metal [fill:#c3cad2] pose-a [animation:bot-pose-a_0.6s_steps(1)_infinite] motion-reduce:[animation:none] motion-reduce:opacity-100" />
          <Pixels cells={ARM_R_DOWN} className="bot-metal [fill:#c3cad2] pose-a [animation:bot-pose-a_0.6s_steps(1)_infinite] motion-reduce:[animation:none] motion-reduce:opacity-100" />
          <Pixels cells={ARM_L_DOWN} className="bot-metal [fill:#c3cad2] pose-b [animation:bot-pose-b_0.6s_steps(1)_infinite] motion-reduce:[animation:none] motion-reduce:opacity-0" />
          <Pixels cells={ARM_R_UP} className="bot-metal [fill:#c3cad2] pose-b [animation:bot-pose-b_0.6s_steps(1)_infinite] motion-reduce:[animation:none] motion-reduce:opacity-0" />
        </g>
        <Pixels cells={LEG_L} className="bot-metal [fill:#c3cad2] leg-l [animation:bot-leg_0.6s_steps(1)_infinite] motion-reduce:[animation:none]" />
        <Pixels cells={LEG_R} className="bot-metal [fill:#c3cad2] leg-r [animation:bot-leg_0.6s_steps(1)_infinite_reverse] motion-reduce:[animation:none]" />
      </g>
    </svg>
  );
}

/** The mood colours the reader's 「!」 is painted in (a canvas cannot use the CSS variable). */
const MOOD_COLOUR: Record<BotMood, string> = { alert: "#d9822b", calm: "#2f8f57", angry: "#e5484d" };

/** 「看书的 Claude 娘」: her frames drawn on a canvas at one pixel per cell, scaled up by CSS. */
export function ReaderArt({ mood }: { mood: BotMood }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const { ms, list } = READER_FRAMES[mood];
    const paint = (frame: string) => {
      ctx.clearRect(0, 0, READER_W, READER_H);
      readerFrame(mood, frame).forEach((c, k) => {
        if (!c) return;
        ctx.fillStyle = c === "mood" ? MOOD_COLOUR[mood] : c;
        ctx.fillRect(k % READER_W, Math.floor(k / READER_W), 1, 1);
      });
    };
    paint(list[0]!);
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let i = 0;
    const timer = setInterval(() => paint(list[(i = (i + 1) % list.length)]!), ms);
    return () => clearInterval(timer);
  }, [mood]);
  return <canvas ref={canvas} className="pixel-bot-art overflow-visible [filter:drop-shadow(0_3px_4px_rgba(0,0,0,0.28))] [.pixel-bot:hover_&]:[transform:scale(1.08)] [.pixel-bot.angry_&]:[animation:bot-shake_0.18s_steps(2)_infinite] motion-reduce:[.pixel-bot.angry_&]:[animation:none] [.settings-pet-preview_&]:h-13 [.settings-pet-preview_&]:w-auto [.settings-pet-preview_&]:[animation:none] reader-art w-22 h-27 [image-rendering:pixelated] [&:not(amo-x)]:[filter:drop-shadow(0_3px_4px_rgba(0,0,0,0.25))] [.pixel-bot.skin-reader.alert_&]:[animation:bot-hop_0.6s_steps(2)_infinite]" width={READER_W} height={READER_H} aria-hidden="true" data-testid="reader-art" />;
}

/** 「AMO 娘」 (2026-10-26): her face for the mood (mascot.ts). */
export function MascotArt({ mood }: { mood: BotMood }) {
  return <img className="pixel-bot-art overflow-visible [filter:drop-shadow(0_3px_4px_rgba(0,0,0,0.28))] [.pixel-bot:hover_&]:[transform:scale(1.08)] [.pixel-bot.angry_&]:[animation:bot-shake_0.18s_steps(2)_infinite] motion-reduce:[.pixel-bot.angry_&]:[animation:none] [.settings-pet-preview_&]:h-13 [.settings-pet-preview_&]:w-auto [.settings-pet-preview_&]:[animation:none] mascot-art w-23 h-23 [&:not(amo-x)]:[filter:drop-shadow(0_3px_4px_rgba(0,0,0,0.25))] [.pixel-bot.skin-mascot.alert_&]:[animation:bot-hop_0.6s_steps(2)_infinite]" src={mascotSrc(PET_FACE[mood])} alt="" aria-hidden="true" draggable={false} data-testid="mascot-art" />;
}

/** `artRef`: the pet's slot, which keeps still while the pet in it shakes (the flying window measures it). */
export function PixelBot({ mood = "alert", skin = "robot", message, onClick, artRef }: { mood?: BotMood; skin?: PetSkin; message: string; onClick(): void; artRef?: Ref<HTMLSpanElement> }) {
  return (
    <button type="button" className={`pixel-bot inline-flex items-end gap-1.5 border-0 bg-transparent p-0 cursor-pointer [color:var(--text)] [animation:bot-pop_0.25s_ease-out] [&.angry]:[--focus-alert:#e5484d] motion-reduce:[animation:none] [.bot-root_&]:[animation:none] ${mood} skin-${skin}`} onClick={onClick} title={`${message}（点一下去处理）`} aria-label={`${message}，点一下去处理`} data-testid="focus-bot">
      <span className="pixel-bot-say relative mb-8.5 [padding:4px_9px] [border-radius:3px] text-[12.5px] font-semibold whitespace-nowrap [background:var(--overlay-strong)] [border:1px_solid_var(--focus-alert)] [color:var(--focus-alert)] [box-shadow:0_2px_6px_var(--shadow)] [&::after]:[content:''] [&::after]:absolute [&::after]:-right-1.5 [&::after]:bottom-2 [&::after]:[border-width:6px] [&::after]:[border-style:solid] [&::after]:[border-color:transparent] [&::after]:[border-left-color:var(--focus-alert)] [&::after]:[border-right-width:0] [&::after]:[border-right-style:none] [&::after]:[border-right-color:currentcolor] [.pixel-bot.angry_&]:[background:#fff1ee] [.pixel-bot.angry_&]:[color:#c62f33] [.pixel-bot.skin-reader_&]:mb-16 [.bot-root_.pixel-bot.skin-reader_&]:mb-14.5 [&:not(amo-x)]:[.pixel-bot.skin-mascot_&]:mb-13 [&:not(amo-x)]:[.bot-root_.pixel-bot.skin-mascot_&]:mb-12 [.bot-root_&]:mb-7.5">{message}</span>
      <span className="pixel-bot-slot flex" ref={artRef}>
        {skin === "reader" ? <ReaderArt mood={mood} /> : skin === "mascot" ? <MascotArt mood={mood} /> : <BotArt mood={mood} />}
      </span>
    </button>
  );
}
