import { MODEL_ICON_CATALOG, findModelIcon, isModelIcon, type ModelBrand, type ModelProfile } from "@amo-studio/protocol";
import { AntigravityIcon, isAntigravityProfile } from "./AntigravityIcon.js";
import claudeIcon from "./model-icons/claude.svg";
import dshIcon from "./model-icons/dsh.png";
import openaiIcon from "./model-icons/openai.svg";

type MarkProfile = Pick<ModelProfile, "id" | "label" | "icon"> & Partial<Pick<ModelProfile, "runtime" | "provider" | "model">>;
type Tone = "mock" | "ds" | "glm" | "cl" | "gpt";

const LETTERS: Record<Tone, string> = { mock: "M", ds: "DS", glm: "Z", cl: "C", gpt: "G" };
const BRAND_TONES: Partial<Record<ModelBrand, Tone>> = { deepseek: "ds", glm: "glm", claude: "cl", openai: "gpt" };
const LOBE_ICONS = import.meta.glob<string>("./model-icons/lobe/*.svg", { eager: true, query: "?url", import: "default" });
const ORCA_COLORS: Partial<Record<ModelBrand, string>> = { claude: claudeIcon, deepseek: dshIcon };

export function Mark({ profile, model, small = false }: { profile: MarkProfile | undefined; model?: string | null | undefined; small?: boolean }) {
  const mock = /\bmock/i.test(`${profile?.id ?? ""} ${profile?.provider ?? ""} ${profile?.label ?? ""}`);
  // Remote labels carry the runtime before " · ". Use the channel name first to avoid marking a routed model as Codex.
  const label = profile?.label.split(" · ").at(-1);
  const brand = mock ? undefined : findModelIcon(model ?? profile?.model) ?? findModelIcon(label) ?? findModelIcon(profile?.provider) ?? findModelIcon(profile?.id) ?? findModelIcon(profile?.label) ?? (profile?.runtime === "dsh" ? "deepseek" : undefined);
  const icon = isModelIcon(profile?.icon) ? profile.icon : brand;
  const size = small ? 14 : 16;
  const classes = `mark${small ? " small" : ""}`;
  if (icon === "antigravity" || (profile && (profile.runtime === "antigravity" || isAntigravityProfile(profile.id)) && !isModelIcon(profile.icon))) return <AntigravityIcon small={small} />;
  if (!icon || icon === "letter") {
    const knownTone = brand && BRAND_TONES[brand];
    const tone = mock ? "mock" : knownTone ?? (profile?.runtime === "claude" ? "cl" : "gpt");
    const letters = brand && !knownTone ? brand[0]?.toUpperCase() : LETTERS[tone];
    return <span className={`${classes} mark-${tone}`} aria-hidden="true" data-model-icon="letter">{letters}</span>;
  }
  const mask = icon === "openai" ? openaiIcon : LOBE_ICONS[`./model-icons/lobe/${icon}.mono.svg`];
  const src = ORCA_COLORS[icon] ?? LOBE_ICONS[`./model-icons/lobe/${icon}.svg`];
  return (
    <span className={classes} aria-hidden="true" data-model-icon={icon}>
      {mask ? (
        <span className="block size-full bg-foreground [mask-position:center] [mask-repeat:no-repeat]" style={{ maskImage: `url("${mask}")`, maskSize: `${size}px` }} />
      ) : (
        <img className="block object-contain" alt="" src={src} width={size} height={size} />
      )}
    </span>
  );
}
