import { describe, expect, test } from "bun:test";
import type { LayoutNode } from "../plugins/layout/layoutTree";
import { neighbourOf } from "../plugins/layout/paneNeighbour";

/** A pane. */
function leaf(id: string): LayoutNode {
  return { kind: "leaf", id, paneTypeId: "editor" };
}

// a | b
//   | c
// d spans the bottom of everything.
const ROOT: LayoutNode = {
  kind: "split",
  id: "outer",
  direction: "column",
  sizes: [0.7, 0.3],
  children: [
    {
      kind: "split",
      id: "top",
      direction: "row",
      sizes: [0.5, 0.5],
      children: [leaf("a"), { kind: "split", id: "right", direction: "column", sizes: [0.5, 0.5], children: [leaf("b"), leaf("c")] }],
    },
    leaf("d"),
  ],
};

describe("the pane on one side of another", () => {
  test("moves between panes side by side and above each other", () => {
    expect(neighbourOf(ROOT, "b", "left")).toBe("a");
    expect(neighbourOf(ROOT, "b", "down")).toBe("c");
    expect(neighbourOf(ROOT, "c", "up")).toBe("b");
    expect(neighbourOf(ROOT, "c", "down")).toBe("d");
  });

  test("of several panes on that side, takes the one beside the middle", () => {
    // The middle of a is the line between b and c, which c begins at.
    expect(neighbourOf(ROOT, "a", "right")).toBe("c");
    // The middle of d is on the right half, under c.
    expect(neighbourOf(ROOT, "d", "up")).toBe("c");
  });

  test("stays put at the edge of the layout", () => {
    expect(neighbourOf(ROOT, "a", "left")).toBeNull();
    expect(neighbourOf(ROOT, "b", "up")).toBeNull();
    expect(neighbourOf(ROOT, "d", "down")).toBeNull();
  });
});
