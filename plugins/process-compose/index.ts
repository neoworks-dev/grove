// The process-compose plugin: the `processCompose` service, the `processCompose` pane type in the
// `main` slot, and the commands and keys that open it and act on the worktree's project. The
// processes are run by process-compose itself (see `src/process_compose.rs`).

import type { Context } from "@neoworks/extension-system";
import stack from "@phosphor-icons/core/regular/stack.svg";
import { gpuiProcessComposeHost } from "./host";
import ProcessPane from "./ProcessPane.svelte";
import { PROCESS_PANE_TYPE, ProcessComposeService } from "./service";

export const processCompose = {
  name: "process-compose",
  inject: ["slots", "commands", "keymap", "workspace", "layout", "worktreeFiles", "editor"],
  apply(ctx: Context) {
    const service = new ProcessComposeService(ctx, {
      host: gpuiProcessComposeHost(),
      workspace: ctx.workspace,
      layout: ctx.layout,
      files: ctx.worktreeFiles,
      every(milliseconds, tick) {
        const timer = setInterval(tick, milliseconds);
        return () => clearInterval(timer);
      },
    });
    ctx.slots.register("main", {
      id: "processCompose",
      key: PROCESS_PANE_TYPE,
      component: ProcessPane,
      props: {
        title: () => "Processes",
        icon: stack,
        service,
        keymap: ctx.keymap,
        layout: ctx.layout,
        openFile: (path: string) => void ctx.editor.openPath(path),
      },
    });
    registerCommands(ctx, service);
    ctx.keymap.allowBareKeys(() => service.acceptsLeaderKey());
    registerKeys(ctx);
  },
};

/** Registers the commands that show the pane and act on the project and the selected process. */
function registerCommands(ctx: Context, service: ProcessComposeService): void {
  const commands = [
    { id: "processes.show", title: "Show", run: () => service.focusFilter() },
    { id: "processes.start", title: "Start project", run: () => service.openAndStart() },
    { id: "processes.stop", title: "Stop project", run: () => service.stopShown() },
    { id: "processes.startOne", title: "Start selected process", run: () => service.actOnSelected("start") },
    { id: "processes.stopOne", title: "Stop selected process", run: () => service.actOnSelected("stop") },
    { id: "processes.restartOne", title: "Restart selected process", run: () => service.actOnSelected("restart") },
  ];
  for (const command of commands) {
    ctx.commands.register({
      id: command.id,
      title: `Processes: ${command.title}`,
      group: "Processes",
      keywords: "process-compose services compose up down",
      run: async () => {
        await command.run();
      },
    });
  }
}

/** Binds the leader keys under `p`, which LazyVim leaves free. */
function registerKeys(ctx: Context): void {
  ctx.keymap.bind([
    { id: "processes.show.leader", keys: "leader p p", command: "processes.show", description: "Processes" },
    { id: "processes.start.leader", keys: "leader p s", command: "processes.start", description: "Start project" },
    { id: "processes.stop.leader", keys: "leader p x", command: "processes.stop", description: "Stop project" },
    { id: "processes.restart.leader", keys: "leader p r", command: "processes.restartOne", description: "Restart process" },
  ]);
}
