import { useState } from "react";
import type { DecisionRequest } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { relativeTime } from "../lib/status.js";
import { ackStuck } from "./ack.js";
import { DecisionAsk } from "./LeadDock.js";
import { isStuck, leadAsks, personName, stuckKey, type Person, type SquadNow } from "./model.js";
import { StandWord } from "./parts.js";

export function SquadNeeds({ link, now, decisions, doing, pick }: { link: HostLink; now: SquadNow; decisions: readonly DecisionRequest[]; doing(person: Person): string; pick(id: string): void }) {
  const [opened, setOpened] = useState<string | null>(null);
  const cards = leadAsks(now, decisions).flatMap((a) => a.card ? [{ a, card: a.card }] : []);
  const needs = now.needs.filter((x) => !cards.some(({ a }) => a.x === x) || x.stand === "approval" || !!x.wait || isStuck(x));
  if (!needs.length && !cards.length) return null;
  return (
    <section className="squad-needs" aria-label="要你做的" data-testid="squad-needs">
      <h3>要你做的 {new Set([...now.needs, ...cards.map(({ a }) => a.x)]).size}</h3>
      {cards.map(({ a, card }) => (
        <DecisionAsk key={`${card.id}:${card.editedAt ?? ""}`} a={a} card={card} link={link} open={opened === card.id} onOpen={(open) => setOpened(open ? card.id : null)} onJump={pick} />
      ))}
      {needs.map((x) => (
        <div key={x.p.sessionId} className="squad-need">
          <button type="button" onClick={() => pick(x.p.sessionId)} data-testid="squad-need" data-session={x.p.sessionId}>
            <span className="squad-need-top">
              <StandWord x={x} />
              <span className="squad-need-name">{personName(x.p).main}</span>
              <span className="sq-time">{relativeTime(x.at)}</span>
            </span>
            <span className="squad-need-what">{doing(x)}</span>
          </button>
          {isStuck(x) && (
            <button type="button" className="link-btn boxed" onClick={() => ackStuck(stuckKey(x))} title="收起这一条；它再卡住时会再出现" data-testid="squad-ack">
              知道了
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
