// The layout plugin: the `layout` service and the main area it draws, registered into the frame's
// `main` slot under the key "workbench". Each pane of the tree shows another `main` entry by key,
// so the editor and the empty pane below are panes like any other. The split, close and focus
// commands, and the keys that run them, belong here too.

import type { Context } from "@neoworks/extension-system";
import EmptyPane from "./EmptyPane.svelte";
import LayoutView from "./LayoutView.svelte";
import { hostLayoutFiles } from "./hostFiles";
import type { PaneDirection } from "./paneNeighbour";
import { LayoutService } from "./service";
import { LayoutStore } from "./store";
import { WINDOW_VIM_KEYS } from "./windowKeys";

export interface LayoutConfig {
  /** The pane type of the first pane; "editor" by default. */
  defaultPane?: string;
  /** The pane type a split opens; by default, the type of the pane that was split. */
  newPane?: string;
}

export const layout = {
  name: "layout",
  inject: ["slots", "commands", "keymap", "workspace"],
  apply(ctx: Context, config: LayoutConfig | undefined) {
    let defaultPane = "editor";
    let newPane: string | null = null;
    if (config && config.defaultPane !== undefined) {
      defaultPane = config.defaultPane;
    }
    if (config && config.newPane !== undefined) {
      newPane = config.newPane;
    }
    const service = new LayoutService(ctx, defaultPane, newPane);
    void service.restoreFrom(new LayoutStore(hostLayoutFiles));
    followOpenedFolder(ctx, service);
    ctx.slots.register("main", { id: "workbench", key: "workbench", component: LayoutView, props: { layout: service } });
    ctx.slots.register("main", { id: "empty", key: "empty", component: EmptyPane, props: { title: "Empty" } });
    registerCommands(ctx, service);
  },
};

/**
 * Shows each opened folder's own layout: the repository's path with the folder opened in it, so
 * selecting another worktree of the same folder keeps the layout. This listener is registered
 * before those of the plugins that use the layout, so they already act on the new project.
 */
function followOpenedFolder(ctx: Context, service: LayoutService): void {
  const showOpenedFolder = (): void => {
    const repo = ctx.workspace.repo();
    if (repo === null) {
      return;
    }
    const subfolder = ctx.workspace.subfolderPath();
    let project = repo.path;
    if (subfolder !== "") {
      project = `${repo.path.replace(/\/+$/, "")}/${subfolder}`;
    }
    void service.showProject(project);
  };
  ctx.workspace.onSelectionChange(showOpenedFolder);
  // The workspace may have opened its folder before this plugin was applied.
  showOpenedFolder();
}

/** Registers the commands that act on the layout, and the keys that run them. */
function registerCommands(ctx: Context, service: LayoutService): void {
  const hasSeveralPanes = () => service.leafCount() > 1;
  ctx.commands.register({ id: "window.splitRight", title: "Split right", group: "Window", run: () => service.splitFocused("row") });
  ctx.commands.register({ id: "window.splitDown", title: "Split down", group: "Window", run: () => service.splitFocused("column") });
  ctx.commands.register({ id: "window.close", title: "Close pane", group: "Window", when: hasSeveralPanes, run: () => service.closeFocused() });
  ctx.commands.register({ id: "window.focusNext", title: "Focus next pane", group: "Window", when: hasSeveralPanes, run: () => service.focusNext() });
  for (const direction of PANE_DIRECTIONS) {
    ctx.commands.register({
      id: `window.focus.${direction.name}`,
      title: `Focus the pane ${direction.title}`,
      group: "Window",
      when: hasSeveralPanes,
      run: () => service.focusDirection(direction.name),
    });
  }
  ctx.keymap.bind(WINDOW_VIM_KEYS);
  registerZoom(ctx, service);
}

/** The sides the focus moves to, with how the palette names each. */
const PANE_DIRECTIONS: { name: PaneDirection; title: string }[] = [
  { name: "left", title: "to the left" },
  { name: "down", title: "below" },
  { name: "up", title: "above" },
  { name: "right", title: "to the right" },
];

/**
 * Registers zooming the focused pane, and its keys. Ctrl + is bound as the `+` key, which has a key
 * of its own on German keyboards, and as `=` with and without Shift for US ones; Ctrl - and Ctrl 0
 * as themselves.
 */
function registerZoom(ctx: Context, service: LayoutService): void {
  ctx.commands.register({ id: "window.zoomIn", title: "Zoom in", group: "Window", run: () => service.zoomFocused("in") });
  ctx.commands.register({ id: "window.zoomOut", title: "Zoom out", group: "Window", run: () => service.zoomFocused("out") });
  ctx.commands.register({ id: "window.zoomReset", title: "Reset zoom", group: "Window", run: () => service.resetFocusedZoom() });
  ctx.keymap.bind([
    { id: "window.zoomIn", keys: "<Ctrl-+>", command: "window.zoomIn", description: "Zoom in" },
    { id: "window.zoomIn.shiftPlus", keys: "<Ctrl-Shift-+>", command: "window.zoomIn", description: "Zoom in" },
    { id: "window.zoomIn.equals", keys: "ctrl+=", command: "window.zoomIn", description: "Zoom in" },
    { id: "window.zoomOut", keys: "ctrl+-", command: "window.zoomOut", description: "Zoom out" },
    { id: "window.zoomReset", keys: "ctrl+0", command: "window.zoomReset", description: "Reset zoom" },
  ]);
}
