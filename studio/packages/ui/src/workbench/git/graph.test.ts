import { describe, expect, it } from "vitest";
import { commitGraph } from "./graph.js";

describe("workbench commit graph", () => {
  it("continues both parents of a merge and joins them at their common ancestor", () => {
    const result = commitGraph([
      { sha: "merge", parents: ["main", "topic"] },
      { sha: "main", parents: ["base"] },
      { sha: "topic", parents: ["base"] },
      { sha: "base", parents: [] },
    ]);
    expect(result.width).toBe(2);
    expect(result.rows).toEqual([
      { lane: 0, incoming: [], outgoing: [{ from: 0, to: 0 }, { from: 0, to: 1 }] },
      { lane: 0, incoming: [0, 1], outgoing: [{ from: 0, to: 0 }, { from: 1, to: 1 }] },
      { lane: 1, incoming: [0, 1], outgoing: [{ from: 0, to: 0 }, { from: 1, to: 0 }] },
      { lane: 0, incoming: [0], outgoing: [] },
    ]);
  });

  it("retains an edge to an older parent beyond the loaded page", () => {
    expect(commitGraph([{ sha: "first", parents: ["outside"] }]).rows).toEqual([
      { lane: 0, incoming: [], outgoing: [{ from: 0, to: 0 }] },
    ]);
  });
});
