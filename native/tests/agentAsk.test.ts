import { describe, expect, test } from "bun:test";
import { Context as RootContext, type Context } from "@neoworks/extension-system";
import { CommandsService } from "../kernel/commands/service";
import type { KeyEventInput } from "../kernel/keymap/keyDispatch";
import { KeymapService } from "../kernel/keymap/service";
import { registerAskCommands } from "../plugins/agent-ask/commands";
import { askMessage } from "../plugins/agent-ask/model";
import { AgentAskService } from "../plugins/agent-ask/service";
import { EditorService, type EditorViewMethods } from "../plugins/editor/service";
import { LayoutService } from "../plugins/layout/service";
import type { ReviewSender } from "../plugins/review-comments/service";
import { FakeDocuments } from "./support/fakeDiffHost";
import { settle } from "./support/fakeSidecar";

const ROOT = "/repo";
const FILE = "/repo/src/a.rs";
const TEXT = "alpha\nbeta\ngamma\ndelta\n";

/** Where a question goes, recording what was sent. */
class RecordingSender implements ReviewSender {
  sent: { sessionId: string; text: string; shown: string }[] = [];
  session: string | null = "s1";

  sessionFor(): string | null {
    return this.session;
  }

  async send(sessionId: string, text: string, shown: string): Promise<void> {
    this.sent.push({ sessionId, text, shown });
  }
}

interface Setup {
  documents: FakeDocuments;
  editor: EditorService;
  layout: LayoutService;
  ask: AgentAskService;
  sender: RecordingSender;
  told: string[];
  leafId: string;
  documentId: number;
}

/** The ask service over a real editor and layout on fake documents, with FILE open and lines 2 to 3 selected. */
async function setUp(): Promise<Setup> {
  const root = new RootContext();
  const documents = new FakeDocuments();
  documents.files.set(FILE, TEXT);
  const setup = { documents, sender: new RecordingSender(), told: [] as string[] } as Setup;
  await root.plugin({
    name: "ask-test",
    apply(ctx: Context) {
      setup.layout = new LayoutService(ctx, "editor", null);
      setup.editor = new EditorService(ctx, documents, setup.layout);
      setup.ask = new AgentAskService(ctx, setup.editor, setup.layout, { paths: () => [ROOT] }, setup.sender, {
        tell: (text) => setup.told.push(text),
      });
    },
  });
  await setup.editor.openPath(FILE);
  setup.leafId = setup.layout.focusedLeafId;
  setup.documentId = setup.editor.active()?.id as number;
  setup.editor.registerView(setup.leafId, {
    async selections() {
      return [{ anchor: { row: 1, column: 0 }, head: { row: 2, column: 3 } }];
    },
    async refresh() {},
    async apply() {
      return { changed: false };
    },
  } as unknown as EditorViewMethods);
  return setup;
}

/** A key press as the window reports it. */
function press(key: string): KeyEventInput {
  return { key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} };
}

describe("asking the agent about the selected lines of a file", () => {
  test("the question goes to the agent with the lines quoted, and the input closes", async () => {
    const setup = await setUp();
    await setup.ask.begin();
    expect(setup.ask.rangeIn(setup.leafId, setup.documentId)).toEqual({ startRow: 1, endRow: 2 });
    setup.ask.setText("Why two lines?");
    await setup.ask.submit();
    expect(setup.sender.sent).toEqual([{ sessionId: "s1", ...askMessage("src/a.rs", { startRow: 1, endRow: 2 }, ["beta", "gamma"], "Why two lines?") }]);
    expect(setup.sender.sent[0].text).toBe("src/a.rs:2-3\n```\nbeta\ngamma\n```\nWhy two lines?");
    expect(setup.ask.isAsking()).toBe(false);
  });

  test("the input sits in a block under the last selected line, gone once it closes", async () => {
    const setup = await setUp();
    await setup.ask.begin();
    const source = `${setup.documentId}/view:${setup.leafId}:ask`;
    expect(setup.documents.decorations.get(source)).toMatchObject([{ kind: "block", start: { row: 2 }, key: "ask" }]);
    await setup.ask.cancel();
    expect(setup.documents.decorations.get(source)).toEqual([]);
    expect(setup.sender.sent).toEqual([]);
  });

  test("with no agent session the input stays and says why", async () => {
    const setup = await setUp();
    setup.sender.session = null;
    await setup.ask.begin();
    setup.ask.setText("Hello?");
    await setup.ask.submit();
    expect(setup.ask.isAsking()).toBe(true);
    expect(setup.told).toHaveLength(1);
  });

  test("space a a opens the input on a file tab", async () => {
    const setup = await setUp();
    const root = new RootContext();
    await root.plugin(CommandsService);
    await root.plugin(KeymapService);
    await root.plugin({ name: "ask-commands", inject: ["commands", "keymap"], apply: (ctx: Context) => registerAskCommands(ctx, setup.ask) });
    root.keymap.allowBareKeys(() => true);
    root.keymap.dispatch(press(" "));
    root.keymap.dispatch(press("a"));
    expect(root.keymap.nextKeys()).toEqual([{ key: "a", description: "Ask the agent", continues: false }]);
    root.keymap.dispatch(press("a"));
    await settle(5);
    expect(setup.ask.isAsking()).toBe(true);
  });
});
