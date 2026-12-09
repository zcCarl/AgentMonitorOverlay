import type { NewSessionInput, Session, Task } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { writeSessionDraft } from "./sessionDraft.js";

export async function startTaskSession(link: HostLink, task: Task, input: NewSessionInput): Promise<Session> {
  const session = await call(link, "POST /api/tasks/:id/sessions", { id: task.id }, input);
  // A task filed with a first sentence keeps it as a draft for the person to review.
  if (task.firstMessage && !task.remote) {
    writeSessionDraft(session.id, task.firstMessage);
    void call(link, "PATCH /api/tasks/:id", { id: task.id }, { firstMessage: "" }).catch(() => undefined);
  }
  return session;
}
