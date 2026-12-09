import { antigravityProfileId, parseRemoteProfileId } from "@amo-studio/protocol";
import icon from "./model-icons/antigravity.svg";

export function isAntigravityProfile(id: string): boolean {
  const local = parseRemoteProfileId(id)?.profileId ?? id;
  return local === "antigravity" || local.startsWith(antigravityProfileId(""));
}

export function AntigravityIcon({ small = false }: { small?: boolean }) {
  const size = small ? 14 : 16;
  return (
    <span className={small ? "mark small" : "mark"} aria-hidden="true" data-model-icon="antigravity">
      <img className="block object-contain" alt="" src={icon} width={size} height={size} />
    </span>
  );
}
