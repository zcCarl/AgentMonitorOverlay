import { Button } from "../orca/components/ui/button.js";
import type { DecisionRequest } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { relativeTime } from "../lib/status.js";
import { ackStuck } from "./ack.js";

import { isStuck, leadAsks, personName, stuckKey, type Person, type SquadNow } from "./model.js";
import { StandWord } from "./parts.js";

export function SquadNeeds({ link, now, decisions, doing, pick }: { link: HostLink; now: SquadNow; decisions: readonly DecisionRequest[]; doing(person: Person): string; pick(id: string): void }) {
  const cards = leadAsks(now, decisions).flatMap((a) => a.card ? [{ a, card: a.card }] : []);
  const needs = now.needs.filter((x) => !cards.some(({ a }) => a.x === x) || x.stand === "approval" || !!x.wait || isStuck(x));
  if (!needs.length && !cards.length) return null;
  return (
    <section className="squad-needs" aria-label="要你做的" data-testid="squad-needs">
      <h3>要你做的 {new Set([...now.needs, ...cards.map(({ a }) => a.x)]).size}</h3>
      {cards.map(({ a, card }) => (
        <Button variant="ghost" size="xs" key={card.id} type="button" className="flex h-auto min-h-12 w-full flex-col items-start justify-start gap-1 rounded-md px-2 py-1.5 text-left text-xs whitespace-normal hover:bg-accent" onClick={() => pick(a.x.p.sessionId)} data-testid="squad-need" data-session={a.x.p.sessionId}><b className="w-full shrink-0 wrap-anywhere">{a.about}</b><span className="line-clamp-2 w-full shrink-0 text-muted-foreground wrap-anywhere">{card.question}</span></Button>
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
