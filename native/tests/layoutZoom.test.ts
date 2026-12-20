import { describe, expect, test } from "bun:test";
import { Context as RootContext, type Context } from "@neoworks/extension-system";
import { parseSequence } from "../kernel/keymap/keySequence";
import { leaves } from "../plugins/layout/layoutTree";
import { LayoutService } from "../plugins/layout/service";
import { ZOOM_STEPS } from "../plugins/layout/zoom";

/** A layout of one editor pane. */
async function setUp(): Promise<LayoutService> {
  const root = new RootContext();
  let layout!: LayoutService;
  await root.plugin({
    name: "layout-test",
    apply: (ctx: Context) => {
      layout = new LayoutService(ctx, "editor", null);
    },
  });
  return layout;
}

describe("zooming a pane", () => {
  test("steps the focused pane in and out, and leaves the other pane as it is", async () => {
    const layout = await setUp();
    const [first] = leaves(layout.root);
    layout.splitFocused("row");
    const second = layout.focusedLeafId;
    expect(second).not.toBe(first.id);
    layout.zoomFocused("in");
    layout.zoomFocused("in");
    expect(layout.zoomOf(second)).toBe(1.25);
    expect(layout.zoomOf(first.id)).toBe(1);
    layout.zoomFocused("out");
    expect(layout.zoomOf(second)).toBe(1.1);
    layout.resetFocusedZoom();
    expect(layout.zoomOf(second)).toBe(1);
  });

  test("stops at the smallest and the largest step", async () => {
    const layout = await setUp();
    const [pane] = leaves(layout.root);
    for (let step = 0; step < 20; step += 1) {
      layout.zoomFocused("out");
    }
    expect(layout.zoomOf(pane.id)).toBe(ZOOM_STEPS[0]);
    for (let step = 0; step < 20; step += 1) {
      layout.zoomFocused("in");
    }
    expect(layout.zoomOf(pane.id)).toBe(ZOOM_STEPS[ZOOM_STEPS.length - 1]);
  });

  test("is kept in the pane's state, which the layout saves", async () => {
    const layout = await setUp();
    const [pane] = leaves(layout.root);
    layout.zoomFocused("in");
    expect(layout.paneState(pane.id)).toEqual({ zoom: 1.1 });
  });

  test("has keys that parse: Ctrl + on its own key and on =, Ctrl - and Ctrl 0", () => {
    for (const keys of ["<Ctrl-+>", "<Ctrl-Shift-+>", "ctrl+=", "ctrl+-", "ctrl+0"]) {
      expect(parseSequence(keys)).not.toBeNull();
    }
  });
});
