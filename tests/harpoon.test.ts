import { describe, expect, test } from "bun:test";
import { Context } from "@neoworks/extension-system";
import { CommandsService } from "../kernel/commands";
import { KeymapService } from "../kernel/keymap";
import { findConflicts } from "../kernel/keymap/keySequence";
import { registerHarpoonCommands } from "../plugins/harpoon/commands";
import { moveMark, renameMarks, stepSlot, type Mark } from "../plugins/harpoon/model";
import { HarpoonService } from "../plugins/harpoon/service";
import { HarpoonStore, marksPath } from "../plugins/harpoon/store";
import { EditorService, type DocumentEvent, type DocumentHost, type DocumentSummary } from "../plugins/editor/service";
import { leaves } from "../plugins/layout/layoutTree";
import { LayoutService } from "../plugins/layout/service";
import { FakeDataFiles, settle } from "./support/fakeWorkspace";

interface Setup {
  root: Context;
  editor: EditorService;
  layout: LayoutService;
  harpoon: HarpoonService;
  data: FakeDataFiles;
  /** The files that are on disk. */
  files: Set<string>;
  /** Reports the cursor of a file as moved, as the host does. */
  moveCursor(path: string, row: number, column: number): void;
}

/** Harpoon over the real editor, layout, commands and keymap, with files that exist unless deleted. */
async function setUp(data = new FakeDataFiles()): Promise<Setup> {
  const documents = new Map<string, DocumentSummary>();
  let emit: (event: DocumentEvent) => void = () => {};
  const host: DocumentHost = {
    async open(path) {
      const known = documents.get(path);
      if (known !== undefined) {
        return known;
      }
      const summary = { id: documents.size + 1, path, title: path.split("/").pop() as string, dirty: false };
      documents.set(path, summary);
      return summary;
    },
    async close() {},
    async save() {},
    async setDecorations() {},
    onEvent(handler) {
      emit = handler;
      return () => {};
    },
  };
  const setup = { root: new Context(), data, files: new Set(["/repo/a.ts", "/repo/b.ts", "/repo/src/c.ts"]) } as Setup;
  await setup.root.plugin(CommandsService);
  await setup.root.plugin(KeymapService);
  await setup.root.plugin({
    name: "harpoon-test",
    apply(ctx: Context) {
      setup.layout = new LayoutService(ctx, "editor", null);
      setup.editor = new EditorService(ctx, host, setup.layout);
      setup.harpoon = new HarpoonService(ctx, {
        store: new HarpoonStore(data),
        editor: setup.editor,
        panes: setup.layout,
        worktreePath: () => "/repo",
        exists: async (path) => setup.files.has(path),
      });
    },
  });
  registerHarpoonCommands(setup.root, setup.harpoon);
  setup.moveCursor = (path, row, column) => {
    emit({ type: "selections", id: documents.get(path)!.id, row, column, count: 1, selected: false });
  };
  await setup.harpoon.ready();
  return setup;
}

/** Opens a file in the focused pane and marks it. */
async function mark(setup: Setup, path: string): Promise<void> {
  await setup.editor.openPath(path);
  await setup.harpoon.add();
}

/** The marked paths, in slot order. */
function paths(setup: Setup): string[] {
  return setup.harpoon.marks().map((entry) => entry.path);
}

/** The marks `paths` stand for, at the start of their files. */
function marksOf(...marked: string[]): Mark[] {
  return marked.map((path) => ({ path, line: 0, column: 0 }));
}

describe("the list", () => {
  test("moving, stepping and renaming", () => {
    const marks = marksOf("/r/a", "/r/b", "/r/d/c");
    expect(moveMark(marks, 0, 2).map((entry) => entry.path)).toEqual(["/r/b", "/r/d/c", "/r/a"]);
    expect(moveMark(marks, 0, 3)).toBe(marks);
    expect(stepSlot(marks, 2, 1, () => true)).toBe(0);
    expect(stepSlot(marks, 0, -1, () => true)).toBe(2);
    expect(stepSlot(marks, -1, -1, () => true)).toBe(2);
    expect(stepSlot(marks, 0, 1, (entry) => entry.path !== "/r/b")).toBe(2);
    expect(stepSlot(marks, 0, 1, () => false)).toBe(-1);
    expect(renameMarks(marks, "/r/d", "/r/e").map((entry) => entry.path)).toEqual(["/r/a", "/r/b", "/r/e/c"]);
    expect(renameMarks(marks, "/r/b", "/r/a").map((entry) => entry.path)).toEqual(["/r/a", "/r/d/c"]);
  });
});

describe("marking", () => {
  test("adds to the end once, saying so the second time, and keeps the list across restarts", async () => {
    const setup = await setUp();
    await mark(setup, "/repo/a.ts");
    await mark(setup, "/repo/b.ts");
    await setup.harpoon.add();
    expect(paths(setup)).toEqual(["/repo/a.ts", "/repo/b.ts"]);
    expect(setup.harpoon.notice()).toBe("Already marked as 2");
    await settle();
    expect(setup.data.texts[marksPath("/data")]).toContain("/repo/b.ts");
    const again = await setUp(setup.data);
    expect(paths(again)).toEqual(["/repo/a.ts", "/repo/b.ts"]);
  });

  test("remove and clear", async () => {
    const setup = await setUp();
    await mark(setup, "/repo/a.ts");
    await mark(setup, "/repo/b.ts");
    await setup.harpoon.removeCurrent();
    expect(paths(setup)).toEqual(["/repo/a.ts"]);
    await setup.harpoon.clear();
    expect(paths(setup)).toEqual([]);
  });

  test("a file that is not what was written is taken as no marks", async () => {
    const setup = await setUp(new FakeDataFiles({ [marksPath("/data")]: "{" }));
    expect(paths(setup)).toEqual([]);
  });
});

describe("jumping", () => {
  test("goes back to where the cursor was left", async () => {
    const setup = await setUp();
    await mark(setup, "/repo/a.ts");
    setup.moveCursor("/repo/a.ts", 12, 3);
    await mark(setup, "/repo/b.ts");
    await setup.harpoon.goTo(0);
    expect(setup.editor.active()?.path).toBe("/repo/a.ts");
    expect(setup.editor.pendingReveal()).toMatchObject({ line: 12, character: 3 });
  });

  test("next and previous wrap and pass over a deleted file, which a slot reports", async () => {
    const setup = await setUp();
    await mark(setup, "/repo/a.ts");
    await mark(setup, "/repo/b.ts");
    await mark(setup, "/repo/src/c.ts");
    await setup.harpoon.step(1);
    expect(setup.editor.active()?.path).toBe("/repo/a.ts");
    await setup.harpoon.step(-1);
    expect(setup.editor.active()?.path).toBe("/repo/src/c.ts");
    setup.files.delete("/repo/b.ts");
    await setup.harpoon.step(-1);
    expect(setup.editor.active()?.path).toBe("/repo/a.ts");
    await setup.harpoon.goTo(1);
    expect(setup.editor.active()?.path).toBe("/repo/a.ts");
    expect(setup.harpoon.notice()).toBe("b.ts is missing");
    expect(setup.harpoon.isMissing("/repo/b.ts")).toBe(true);
  });

  test("marks follow a renamed folder", async () => {
    const setup = await setUp();
    await mark(setup, "/repo/src/c.ts");
    await setup.harpoon.followMove("/repo/src", "/repo/lib");
    expect(paths(setup)).toEqual(["/repo/lib/c.ts"]);
  });

  test("a split shows the marked file alone in the new pane", async () => {
    const setup = await setUp();
    await mark(setup, "/repo/a.ts");
    await setup.editor.openPath("/repo/b.ts");
    await setup.harpoon.openInSplit(0, "row");
    const panes = leaves(setup.layout.root);
    expect(panes).toHaveLength(2);
    expect(setup.editor.tabsIn(panes[1].id).map((tab) => tab.title)).toEqual(["a.ts"]);
  });
});

describe("the keys", () => {
  test("space H marks, space 1 jumps and space h opens the menu, without clashing", async () => {
    const setup = await setUp();
    setup.root.keymap.allowBareKeys(() => true);
    /** Types a leader sequence of one key. */
    const leader = async (key: string): Promise<void> => {
      for (const typed of [" ", key]) {
        setup.root.keymap.dispatch({ key: typed, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} });
      }
      await settle(5);
    };
    await setup.editor.openPath("/repo/a.ts");
    await leader("H");
    await setup.editor.openPath("/repo/b.ts");
    await leader("1");
    expect(setup.editor.active()?.path).toBe("/repo/a.ts");
    await leader("h");
    expect(setup.harpoon.isMenuOpen()).toBe(true);
    const entries = setup.root.keymap.effective().map((binding) => ({ id: binding.id, sequence: binding.sequence }));
    expect(findConflicts(entries)).toEqual([]);
  });
});
