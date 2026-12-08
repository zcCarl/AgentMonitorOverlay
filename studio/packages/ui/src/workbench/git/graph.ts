import type { GitCommit } from "@amo-studio/protocol";

export interface CommitGraphRow {
  lane: number;
  incoming: number[];
  outgoing: { from: number; to: number }[];
}

export function commitGraph(commits: readonly Pick<GitCommit, "sha" | "parents">[]): { width: number; rows: CommitGraphRow[] } {
  let width = 1;
  let next: string[] = [];
  const rows = commits.map(({ sha, parents }) => {
    const previous = next;
    const found = previous.indexOf(sha);
    const lane = found < 0 ? previous.length : found;
    const from = found < 0 ? [...previous, sha] : previous;
    next = from.filter((id) => id !== sha);
    parents.forEach((parent, index) => {
      if (!next.includes(parent)) next.splice(index === 0 ? lane : next.length, 0, parent);
    });
    width = Math.max(width, from.length, next.length);
    return {
      lane,
      incoming: previous.map((_, index) => index),
      outgoing: from.flatMap((id, index) => (id === sha ? parents : [id]).map((target) => ({ from: index, to: next.indexOf(target) }))),
    };
  });
  return { width, rows };
}
