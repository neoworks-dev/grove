import { describe, expect, test } from "bun:test";
import { Context as RootContext, type Context } from "@neoworks/extension-system";
import { leaves } from "../plugins/layout/layoutTree";
import { LayoutService } from "../plugins/layout/service";
import { LayoutStore, layoutPath, parseLayout, type LayoutFiles } from "../plugins/layout/store";
import { PanelService } from "../plugins/panel/service";
import { EditorService } from "../plugins/editor/service";
import { FakeDocuments } from "./support/fakeDiffHost";

/** A data directory in memory. */
function memoryFiles(): LayoutFiles & { written: Map<string, string> } {
  const written = new Map<string, string>();
  return {
    written,
    async dataDirectory() {
      return "/data";
    },
    async readIfExists(path) {
      const text = written.get(path);
      if (text === undefined) {
        return null;
      }
      return text;
    },
    async writeText(path, text) {
      written.set(path, text);
    },
  };
}

/** A layout service of one editor pane, as the plugin makes it. */
async function makeLayout(): Promise<LayoutService> {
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

/** A bottom panel that starts open and keeps its state with a layout, as the plugin makes it. */
async function makePanel(layout: LayoutService): Promise<PanelService> {
  const root = new RootContext();
  let panel!: PanelService;
  await root.plugin({
    name: "panel-test",
    apply: (ctx: Context) => {
      panel = new PanelService(ctx, true, layout);
    },
  });
  await layout.ready();
  return panel;
}

/** An editor over a layout, as the plugin makes it. */
async function makeEditor(layout: LayoutService, documents: FakeDocuments): Promise<EditorService> {
  const root = new RootContext();
  let editor!: EditorService;
  await root.plugin({
    name: "editor-test",
    apply: (ctx: Context) => {
      editor = new EditorService(ctx, documents, layout);
    },
  });
  await layout.ready();
  return editor;
}

describe("the layout between runs", () => {
  test("is put back with its panes, the focus and each pane's zoom", async () => {
    const files = memoryFiles();
    const first = await makeLayout();
    await first.restoreFrom(new LayoutStore(files));
    expect(first.wasRestored()).toBe(false);
    first.splitFocused("row", "agent");
    first.setPaneState(first.focusedLeafId, { sessionId: "s1" });
    first.zoomFocused("in");
    const focused = first.focusedLeafId;
    await Bun.sleep(600);
    expect(files.written.has(layoutPath("/data"))).toBe(true);

    const second = await makeLayout();
    await second.restoreFrom(new LayoutStore(files));
    expect(second.wasRestored()).toBe(true);
    expect(leaves(second.root).map((leaf) => leaf.paneTypeId)).toEqual(["editor", "agent"]);
    expect(second.focusedLeafId).toBe(focused);
    expect(second.paneState(focused)).toEqual({ sessionId: "s1", zoom: 1.1 });
  });

  test("is written once after a burst of changes, not on every one", async () => {
    const files = memoryFiles();
    let writes = 0;
    const counting: LayoutFiles = {
      ...files,
      async writeText(path, text) {
        writes += 1;
        await files.writeText(path, text);
      },
    };
    const layout = await makeLayout();
    await layout.restoreFrom(new LayoutStore(counting));
    for (let step = 0; step < 10; step += 1) {
      layout.zoomFocused("in");
    }
    await Bun.sleep(600);
    expect(writes).toBe(1);
  });

  test("each project keeps its own layout, and the first one opened takes over the layout shown", async () => {
    const files = memoryFiles();
    const layout = await makeLayout();
    await layout.restoreFrom(new LayoutStore(files));
    layout.splitFocused("row", "agent");
    layout.setPaneState(layout.focusedLeafId, { sessionId: "grove-chat" });
    const chatLeaf = layout.focusedLeafId;
    const shown: boolean[] = [];
    layout.onProjectShown((restored) => shown.push(restored));

    await layout.showProject("/work/grove");
    expect(leaves(layout.root).map((leaf) => leaf.paneTypeId)).toEqual(["editor", "agent"]);

    await layout.showProject("/work/other");
    expect(leaves(layout.root).map((leaf) => leaf.paneTypeId)).toEqual(["editor"]);
    expect(layout.wasRestored()).toBe(false);

    await layout.showProject("/work/grove");
    expect(leaves(layout.root).map((leaf) => leaf.paneTypeId)).toEqual(["editor", "agent"]);
    expect(layout.paneState(chatLeaf)).toEqual({ sessionId: "grove-chat" });
    expect(layout.wasRestored()).toBe(true);
    expect(shown).toEqual([false, false, true]);
  });

  test("a bottom panel closed stays closed in the next run, and each project keeps its own", async () => {
    const files = memoryFiles();
    const first = await makeLayout();
    await first.restoreFrom(new LayoutStore(files));
    await first.showProject("/work/grove");
    const firstPanel = await makePanel(first);
    expect(firstPanel.isOpen()).toBe(true);
    firstPanel.close();
    await Bun.sleep(600);

    const second = await makeLayout();
    await second.restoreFrom(new LayoutStore(files));
    const secondPanel = await makePanel(second);
    await second.showProject("/work/grove");
    expect(secondPanel.isOpen()).toBe(false);
    await second.showProject("/work/other");
    expect(secondPanel.isOpen()).toBe(true);
    await second.showProject("/work/grove");
    expect(secondPanel.isOpen()).toBe(false);
  });

  test("an editor pane's open files come back in the next run, in order, with the one in front", async () => {
    const files = memoryFiles();
    const documents = new FakeDocuments();
    documents.files.set("/work/grove/a.ts", "a");
    documents.files.set("/work/grove/b.ts", "b");
    documents.files.set("/work/grove/c.ts", "c");
    const first = await makeLayout();
    await first.restoreFrom(new LayoutStore(files));
    await first.showProject("/work/grove");
    const firstEditor = await makeEditor(first, documents);
    await firstEditor.openPath("/work/grove/a.ts");
    await firstEditor.openPath("/work/grove/b.ts");
    await firstEditor.openPath("/work/grove/c.ts");
    firstEditor.select(first.focusedLeafId, firstEditor.buffers()[1].id);
    await Bun.sleep(600);

    const second = await makeLayout();
    await second.restoreFrom(new LayoutStore(files));
    const restarted = new FakeDocuments();
    restarted.files = documents.files;
    const secondEditor = await makeEditor(second, restarted);
    await second.showProject("/work/grove");
    await Bun.sleep(10);
    const tabs = secondEditor.tabsIn(second.focusedLeafId);
    expect(tabs.map((tab) => tab.path)).toEqual(["/work/grove/a.ts", "/work/grove/b.ts", "/work/grove/c.ts"]);
    expect(secondEditor.activeIn(second.focusedLeafId)?.path).toBe("/work/grove/b.ts");
  });

  test("a project's tabs come back when the layout shown before it has a tab in the same pane", async () => {
    const files = memoryFiles();
    const documents = new FakeDocuments();
    for (const path of ["/tmp/scratch.ts", "/work/grove/a.ts", "/work/grove/b.ts", "/work/grove/README.md"]) {
      documents.files.set(path, "text");
    }
    const layout = await makeLayout();
    const leaf = { kind: "leaf", id: layout.focusedLeafId, paneTypeId: "editor" };
    const layoutWith = (paneState: Record<string, unknown>) =>
      JSON.stringify({ version: 1, root: { ...leaf, paneState }, focusedLeafId: leaf.id, extras: {} });
    files.written.set(layoutPath("/data"), layoutWith({ files: ["/tmp/scratch.ts"], activeFile: "/tmp/scratch.ts" }));
    files.written.set(
      layoutPath("/data", "/work/grove"),
      layoutWith({ files: ["/work/grove/b.ts", "/work/grove/a.ts"], pinnedFiles: ["/work/grove/b.ts"], activeFile: "/work/grove/a.ts" }),
    );
    await layout.restoreFrom(new LayoutStore(files));
    const editor = await makeEditor(layout, documents);
    await Bun.sleep(10);
    expect(editor.tabsIn(leaf.id).map((tab) => tab.path)).toEqual(["/tmp/scratch.ts"]);
    editor.openAtStart("/work/grove/README.md");
    await layout.showProject("/work/grove");
    await Bun.sleep(10);
    const tabs = editor.tabsIn(leaf.id);
    expect(tabs.map((tab) => [tab.path, tab.pinned])).toEqual([
      ["/work/grove/b.ts", true],
      ["/work/grove/a.ts", false],
      ["/work/grove/README.md", false],
    ]);
    expect(editor.activeIn(leaf.id)?.path).toBe("/work/grove/README.md");
  });

  test("a change to the old layout while the new one loads is not kept in either", async () => {
    const files = memoryFiles();
    const layout = await makeLayout();
    await layout.restoreFrom(new LayoutStore(files));
    await layout.showProject("/work/grove");
    const switching = layout.showProject("/work/other");
    layout.splitFocused("row", "agent");
    await switching;
    await Bun.sleep(600);
    expect(leaves(layout.root).map((leaf) => leaf.paneTypeId)).toEqual(["editor"]);
    await layout.showProject("/work/grove");
    expect(leaves(layout.root).map((leaf) => leaf.paneTypeId)).toEqual(["editor"]);
  });

  test("falls back to the default for a file that is not a layout, and a focus that names no pane", () => {
    expect(parseLayout("not json")).toBeNull();
    expect(parseLayout(JSON.stringify({ root: { kind: "nothing" } }))).toBeNull();
    const parsed = parseLayout(JSON.stringify({ root: { kind: "leaf", id: "leaf-1", paneTypeId: "editor" }, focusedLeafId: "leaf-9" }));
    expect(parsed?.focusedLeafId).toBe("leaf-1");
  });
});
