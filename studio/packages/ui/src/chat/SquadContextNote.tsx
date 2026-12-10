import { Markdown } from "../lib/markdown.js";

const ROLE = /^(?:[A-Za-z][A-Za-z0-9 -]*: )?## 小队「[^\n]+」：你是领队\n/m;
const DIVIDER = "\n\n---\n\n";
const OPENED = /^（这个会话是[^\n]*通过 AMO Studio 开的[^\n]*mailbox_send 给会话 s-[a-z0-9-]+[^\n]*）$/;

export function splitSquadContext(text: string) {
  const sections: Array<{ label: string; text: string }> = [];
  const role = ROLE.exec(text);
  const template = role ? text.indexOf("\n- 模板：", role.index) : -1;
  const roleEnd = template >= 0 ? text.indexOf(DIVIDER, template) : -1;
  if (role && roleEnd >= 0) {
    const heading = role.index + role[0].indexOf("## ");
    sections.push({ label: "领队角色卡", text: text.slice(heading, roleEnd) });
    text = text.slice(0, heading) + text.slice(roleEnd + DIVIDER.length);
  }
  const noteStart = text.lastIndexOf("\n\n（这个会话是");
  const start = noteStart < 0 ? 0 : noteStart + 2;
  const footer = text.slice(start).trimEnd();
  if (OPENED.test(footer)) {
    sections.push({ label: "会话附注", text: footer });
    text = noteStart < 0 ? "" : text.slice(0, noteStart);
  }
  return { text, sections };
}

export function SquadContextNote({ sections }: Pick<ReturnType<typeof splitSquadContext>, "sections">) {
  return sections.map(({ label, text }) => (
    <details key={label} className="mt-1 min-w-0 max-w-full whitespace-normal text-xs text-muted-foreground" data-testid="squad-context-note">
      <summary className="w-fit cursor-pointer rounded-full border border-dashed border-border px-2 py-0.5 focus-visible:outline-2 focus-visible:outline-ring hover:text-foreground">{label}</summary>
      <div className="mt-1 wrap-anywhere rounded-md border border-border bg-card px-2 py-1 text-foreground"><Markdown source={text} /></div>
    </details>
  ));
}
