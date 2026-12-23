import { describe, expect, test } from "bun:test";
import type { Context } from "@neoworks/extension-system";
import { Context as RootContext } from "@neoworks/extension-system";
import { bufferItem } from "../plugins/buffer-picker/items";
import { EditorService, type DocumentEvent, type DocumentHost, type DocumentSummary } from "../plugins/editor/service";
import { LayoutService } from "../plugins/layout/service";

/** A host that keeps one document per path and never fails. */
function simpleHost(): DocumentHost {
  const documents = new Map<string, DocumentSummary>();
  return {
    async open(path) {
      const existing = documents.get(path);
      if (existing) {
        return existing;
      }
      const summary = { id: documents.size + 1, path, title: path.split("/").pop() as string, dirty: path.includes("dirty") };
      documents.set(path, summary);
      return summary;
    },
    async close() {},
    async save() {},
    async setDecorations() {},
    onEvent(_handler: (event: DocumentEvent) => void) {
      return () => {};
    },
  };
}

interface Setup {
  layout: LayoutService;
  editor: EditorService;
}

/** One editor pane that kept `state` from an earlier run, and the editor service over it. */
async function setUp(state: Record<string, unknown> = {}): Promise<Setup> {
  const root = new RootContext();
  let layout!: LayoutService;
  let editor!: EditorService;
  await root.plugin({
    name: "editor-test",
    apply: (ctx: Context) => {
      layout = new LayoutService(ctx, "editor", null);
      layout.setPaneState(layout.focusedLeafId, state);
      editor = new EditorService(ctx, simpleHost(), layout);
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { layout, editor };
}

/** One editor pane with these files open, the last one shown. */
async function setUpWith(...names: string[]): Promise<Setup> {
  const setup = await setUp();
  for (const name of names) {
    await setup.editor.openPath(`/src/${name}`);
  }
  return setup;
}

/** The titles of the focused pane's tabs. */
function titles(setup: Setup): string[] {
  return setup.editor.tabsIn(setup.layout.focusedLeafId).map((tab) => tab.title);
}

describe("closing several tabs", () => {
  test("others, left and right are seen from the shown tab", async () => {
    const left = await setUpWith("a", "b", "c", "b");
    await left.editor.closeTabsBeside("left");
    expect(titles(left)).toEqual(["b", "c"]);
    const right = await setUpWith("a", "b", "c", "b");
    await right.editor.closeTabsBeside("right");
    expect(titles(right)).toEqual(["a", "b"]);
    const others = await setUpWith("a", "b", "c", "b");
    await others.editor.closeTabsBeside("others");
    expect(titles(others)).toEqual(["b"]);
  });

  test("pinned tabs stay", async () => {
    const setup = await setUpWith("a", "b", "c");
    setup.editor.togglePinActiveTab();
    await setup.editor.openPath("/src/b");
    await setup.editor.closeTabsBeside("others");
    expect(titles(setup)).toEqual(["c", "b"]);
    await setup.editor.closeUnpinnedTabs();
    expect(titles(setup)).toEqual(["c"]);
  });

  test("cancelling the question about unsaved changes keeps that tab and the ones after it", async () => {
    const setup = await setUpWith("a", "dirty", "c", "d");
    const closing = setup.editor.closeTabsBeside("others");
    await new Promise((resolve) => setTimeout(resolve, 0));
    setup.editor.answerConfirmClose("cancel");
    await closing;
    expect(titles(setup)).toEqual(["dirty", "c", "d"]);
  });
});

describe("pinning", () => {
  test("puts the tab after the pinned ones, and unpinning puts it before the others", async () => {
    const setup = await setUpWith("a", "b", "c");
    setup.editor.togglePinActiveTab();
    expect(titles(setup)).toEqual(["c", "a", "b"]);
    await setup.editor.openPath("/src/b");
    setup.editor.togglePinActiveTab();
    expect(titles(setup)).toEqual(["c", "b", "a"]);
    await setup.editor.openPath("/src/c");
    setup.editor.togglePinActiveTab();
    expect(titles(setup)).toEqual(["b", "c", "a"]);
  });

  test("lasts across a restart", async () => {
    const before = await setUpWith("a", "b", "c");
    before.editor.togglePinActiveTab();
    const kept = before.layout.paneState(before.layout.focusedLeafId);
    const after = await setUp({ ...kept });
    const tabs = after.editor.tabsIn(after.layout.focusedLeafId);
    expect(tabs.map((tab) => [tab.title, tab.pinned])).toEqual([["c", true], ["a", false], ["b", false]]);
  });
});

describe("the alternate tab", () => {
  test("goes back and forth between the last two", async () => {
    const setup = await setUpWith("a", "b", "c", "a");
    setup.editor.showAlternateTab();
    expect(setup.editor.active()?.title).toBe("c");
    setup.editor.showAlternateTab();
    expect(setup.editor.active()?.title).toBe("a");
  });

  test("is forgotten when it is closed", async () => {
    const setup = await setUpWith("a", "b");
    await setup.editor.closeTabsBeside("others");
    setup.editor.showAlternateTab();
    expect(setup.editor.active()?.title).toBe("b");
  });
});

describe("the buffer picker's rows", () => {
  test("name a file by its path in the project, one outside it in full, and say when it is unsaved", () => {
    const buffer = { id: 1, title: "a.ts", dirty: false, indent: null };
    expect(bufferItem("/project", { ...buffer, path: "/project/src/a.ts" })).toMatchObject({ title: "a.ts", detail: "src", target: { path: "/project/src/a.ts" } });
    expect(bufferItem("/project", { ...buffer, path: "/etc/hosts", dirty: true })).toMatchObject({ title: "hosts", detail: "/etc (unsaved)", target: { path: "/etc/hosts" } });
  });
});
