import type { QuestionAnswer, QuestionReply } from "@amo-studio/protocol";
import { boundedText, HostError } from "../../core/shared.js";

/** Checks the shape of a question reply (the answers' sizes are bounded: they go to the model as they are). */
export function questionReply(body: unknown): QuestionReply {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  switch (b.action) {
    case "dismiss":
    case "approve":
      return { action: b.action };
    case "revise": {
      const annotations = Array.isArray(b.annotations) ? b.annotations.filter((a): a is string => typeof a === "string") : [];
      // With annotations the words may be empty (checked again once they are put together).
      const feedback = annotations.length && !(typeof b.feedback === "string" && b.feedback.trim()) ? "" : boundedText(b.feedback, "feedback", 20_000);
      return { action: "revise", feedback, ...(annotations.length ? { annotations } : {}) };
    }
    case "submit":
      if (!b.values || typeof b.values !== "object" || Array.isArray(b.values)) throw new HostError("bad_request", "values must be an object");
      return { action: "submit", values: b.values as Record<string, unknown> };
    case "answer": {
      if (!Array.isArray(b.answers)) throw new HostError("bad_request", "answers must be a list");
      const answers: QuestionAnswer[] = b.answers.map((a: unknown) => {
        const x = a && typeof a === "object" ? (a as Record<string, unknown>) : {};
        if (typeof x.id !== "string") throw new HostError("bad_request", "every answer needs the id of its question");
        const selected = Array.isArray(x.selected) ? x.selected.filter((l): l is string => typeof l === "string") : [];
        const other = typeof x.other === "string" ? x.other : undefined;
        if (other && other.length > 20_000) throw new HostError("bad_request", "an answer is too long");
        return { id: x.id, selected, ...(other !== undefined ? { other } : {}), ...(x.skipped === true ? { skipped: true } : {}) };
      });
      return { action: "answer", answers };
    }
    default:
      throw new HostError("bad_request", `unknown action ${String(b.action)}`);
  }
}
