import { describe, expect, test } from "bun:test";
import { Context } from "@neoworks/extension-system";
import { CommandsService } from "../kernel/commands";
import { KeymapService, type KeyBinding, type KeyEventInput } from "../kernel/keymap";
import { findConflicts } from "../kernel/keymap/keySequence";
import { contentSearch } from "../plugins/content-search";
import { LANGUAGE_COMMANDS, LANGUAGE_VIM_KEYS } from "../plugins/editor/languageCommands";
import { TAB_VIM_KEYS } from "../plugins/editor/tabKeys";
import { filePicker } from "../plugins/file-picker";
import { WINDOW_VIM_KEYS } from "../plugins/layout/windowKeys";
import type { PickerSource } from "../plugins/picker/service";
import { LEADER_GROUPS } from "../plugins/which-key/leaderGroups";

/** A window key event as svelte-gpui delivers it; `ctrl+h` is h with Ctrl held. */
function press(token: string): KeyEventInput {
  let key = token;
  let ctrlKey = false;
  if (token.startsWith("ctrl+")) {
    key = token.slice("ctrl+".length);
    ctrlKey = true;
  }
  return {
    key,
    ctrlKey,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault() {},
    stopPropagation() {},
  };
}

/** The window keys that type a binding's keys, with `leader` as the space bar. */
function keysTyped(keys: string): string[] {
  return keys.split(" ").map((token) => {
    if (token === "leader" || token === "space") {
      return " ";
    }
    if (token === "tab") {
      return "Tab";
    }
    return token;
  });
}

/** Lets a command that `run` started finish. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface Setup {
  root: Context;
  ran: string[];
  pickers: PickerSource[];
}

/**
 * The keymap and commands for real, with the LazyVim key tables of the plugins that keep them in a
 * file the host does not load, a stub for each command they name, and the pickers' plugins over fakes.
 */
async function setUp(): Promise<Setup> {
  const setup: Setup = { root: new Context(), ran: [], pickers: [] };
  await setup.root.plugin(CommandsService);
  await setup.root.plugin(KeymapService);
  setup.root.provide("picker", { open: (source: PickerSource) => void setup.pickers.push(source) } as never);
  setup.root.provide("ripgrep", { root: () => "/project" } as never);
  setup.root.provide("editor", {} as never);
  const tables: KeyBinding[][] = [LANGUAGE_VIM_KEYS, TAB_VIM_KEYS, WINDOW_VIM_KEYS];
  for (const table of tables) {
    for (const binding of table) {
      if (setup.root.commands.get(binding.command) === undefined) {
        setup.root.commands.register({ id: binding.command, title: binding.command, run: () => void setup.ran.push(binding.command) });
      }
    }
    setup.root.keymap.bind(table);
  }
  await setup.root.plugin(filePicker);
  await setup.root.plugin(contentSearch);
  setup.root.keymap.allowBareKeys(() => true);
  return setup;
}

/** Types a binding's keys into the keymap. */
function typeKeys(setup: Setup, keys: string): void {
  for (const key of keysTyped(keys)) {
    setup.root.keymap.dispatch(press(key));
  }
}

describe("LazyVim's keys in the keymap", () => {
  test("space c r renames, and the other code keys run their commands", async () => {
    const setup = await setUp();
    typeKeys(setup, "leader c r");
    await settle();
    expect(setup.ran).toEqual(["editor.rename"]);
    typeKeys(setup, "leader c a");
    typeKeys(setup, "leader c f");
    await settle();
    expect(setup.ran).toEqual(["editor.rename", "editor.codeAction", "editor.formatDocument"]);
  });

  test("every key of the editor, tab and window tables runs the command it names", async () => {
    const setup = await setUp();
    for (const binding of [...LANGUAGE_VIM_KEYS, ...TAB_VIM_KEYS, ...WINDOW_VIM_KEYS]) {
      setup.ran.length = 0;
      typeKeys(setup, binding.keys);
      await settle();
      expect(setup.ran, binding.keys).toEqual([binding.command]);
    }
  });

  test("the commands the tables name are ones the editor plugin registers", () => {
    const registered = new Set(LANGUAGE_COMMANDS.map((command) => command.id));
    for (const binding of LANGUAGE_VIM_KEYS) {
      expect(registered.has(binding.command), binding.command).toBe(true);
    }
  });

  test("the leader is left to the editor wherever no plugin vouches that bare keys are not typing", async () => {
    const root = new Context();
    await root.plugin(CommandsService);
    await root.plugin(KeymapService);
    const ran: string[] = [];
    root.commands.register({ id: "go.nextTab", title: "Next tab", run: () => void ran.push("go.nextTab") });
    root.keymap.bind(TAB_VIM_KEYS);
    expect(root.keymap.dispatch(press(" "))).toBe(false);
    await settle();
    expect(ran).toEqual([]);
  });

  test("the files and search keys open the pickers", async () => {
    const setup = await setUp();
    for (const keys of ["leader f f", "leader f F", "leader space", "leader s g", "leader s G", "leader /"]) {
      const before = setup.pickers.length;
      typeKeys(setup, keys);
      await settle();
      expect(setup.pickers.length, keys).toBe(before + 1);
    }
  });

  test("no two of these keys claim the same sequence or shadow one another", async () => {
    const { root } = await setUp();
    const entries = root.keymap.effective().map((binding) => ({ id: binding.id, sequence: binding.sequence }));
    expect(findConflicts(entries)).toEqual([]);
  });
});

describe("which-key's names for the leader's groups", () => {
  test("every prefix parses as a leader sequence", () => {
    for (const group of LEADER_GROUPS) {
      expect(group.keys.startsWith("leader ")).toBe(true);
      expect(group.name).not.toBe("");
    }
  });

  test("space lists the groups under their LazyVim names", async () => {
    const { root } = await setUp();
    for (const group of LEADER_GROUPS) {
      root.keymap.describeGroup(group.keys, group.name);
    }
    root.keymap.dispatch(press(" "));
    const rows = root.keymap.nextKeys();
    const nameOf = (key: string) => rows.find((row) => row.key === key)?.group;
    expect(nameOf("c")).toBe("code");
    expect(nameOf("f")).toBe("file/find");
    expect(nameOf("s")).toBe("search");
    expect(nameOf("b")).toBe("buffer");
    expect(nameOf("w")).toBe("windows");
    expect(nameOf("⇥")).toBe("tabs");
    expect(rows.find((row) => row.key === "c")?.continues).toBe(true);
  });

  test("a prefix under another one is named too, and a name leaves with its caller", async () => {
    const { root } = await setUp();
    root.keymap.bind({ id: "hunk", keys: "leader g h s", command: "editor.rename", description: "Stage hunk" });
    root.keymap.bind({ id: "status", keys: "leader g s", command: "editor.rename", description: "Status" });
    const withdraw = [
      root.keymap.describeGroup("leader g", "git"),
      root.keymap.describeGroup("leader g h", "hunks"),
    ];
    root.keymap.dispatch(press(" "));
    root.keymap.dispatch(press("g"));
    expect(root.keymap.nextKeys().find((row) => row.key === "h")?.group).toBe("hunks");
    root.keymap.cancelPending();
    root.keymap.dispatch(press(" "));
    expect(root.keymap.nextKeys().find((row) => row.key === "g")?.group).toBe("git");
    withdraw[1]();
    root.keymap.dispatch(press("g"));
    expect(root.keymap.nextKeys().find((row) => row.key === "h")?.group).toBeUndefined();
  });

  test("a name for a sequence that does not parse is ignored", async () => {
    const { root } = await setUp();
    root.keymap.describeGroup("ctrl+", "nothing")();
    root.keymap.dispatch(press(" "));
    expect(root.keymap.nextKeys().length).toBeGreaterThan(0);
  });
});
