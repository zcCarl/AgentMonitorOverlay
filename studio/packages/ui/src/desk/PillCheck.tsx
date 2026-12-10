import { Check } from "lucide-react";
import { cn } from "../orca/lib/class-names.js";

/** A pill with a box, as the new-task page's 「设为主控」. */
export function PillCheck({ label, checked, disabled, onChange, testId, title }: { label: string; checked: boolean; disabled?: boolean; onChange(on: boolean): void; testId: string; title?: string }) {
  return (
    <label
      className={cn(
        "inline-flex min-h-7 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors select-none",
        checked ? "border-border bg-background text-foreground shadow-2xs" : "border-transparent bg-muted/65 text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground",
        disabled ? "opacity-60 cursor-default" : "cursor-pointer",
      )}
      title={title}
    >
      <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
        <input type="checkbox" className="peer appearance-none size-3.5 rounded-[4px] border border-muted-foreground/45 bg-background transition-colors checked:border-foreground checked:bg-foreground disabled:cursor-default cursor-pointer" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
        <Check className="pointer-events-none absolute size-2.5 text-background opacity-0 transition-opacity peer-checked:opacity-100" strokeWidth={3} />
      </span>
      <span className="whitespace-normal wrap-anywhere">{label}</span>
    </label>
  );
}
