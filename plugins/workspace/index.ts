// The workspace plugin: the open repository as a service, the command that opens another,
// the repository's name on the header's pill and its branch in the status bar. At start it reopens
// the repository the host names with `GROVE_REPO`, or else the last one.

import type { Context } from "@neoworks/extension-system";
import { files, invoke } from "@neoworks/svelte-gpui";
import BranchStatus from "./BranchStatus.svelte";
import OpenFolderHint from "./OpenFolderHint.svelte";
import RepoCommandCenter from "./RepoCommandCenter.svelte";
import { hostLayoutFiles } from "../layout/hostFiles";
import { gpuiRepositoryHost } from "./repositoryHost";
import { WorkspaceService } from "./service";
import { WorkspaceStore } from "./store";

/** Asks for a folder with the system's dialog; resolves to null when cancelled. */
async function pickFolder(): Promise<string | null> {
  const picked = await files.pickFiles({ directories: true, prompt: "Open folder" });
  if (picked === null || picked.length === 0) {
    return null;
  }
  return picked[0];
}

/** The repository the host was started on, or an empty string. */
async function startingRepository(): Promise<string> {
  try {
    return await invoke<string>("initial_repo");
  } catch {
    return "";
  }
}

export const workspace = {
  name: "workspace",
  inject: ["worktreeFiles", "profile", "slots", "commands", "keymap"],
  apply(ctx: Context) {
    const service = new WorkspaceService(ctx, new WorkspaceStore(hostLayoutFiles), gpuiRepositoryHost());
    // Wins over the header's own pill by priority, so the pill carries the repository's name.
    ctx.slots.register("header.center", {
      id: "command-center",
      order: 0,
      priority: 50,
      component: RepoCommandCenter,
      props: { workspace: service, fallbackLabel: "grove" },
    });
    ctx.slots.register("statusbar", { id: "workspace.branch", order: 0, component: BranchStatus, props: { workspace: service } });
    ctx.slots.register("editor.empty", { id: "workspace.openFolder", order: 0, component: OpenFolderHint, props: { workspace: service } });
    ctx.commands.register({
      id: "workspace.openFolder",
      title: "Open Folder…",
      group: "File",
      run: async () => {
        const folder = await pickFolder();
        if (folder !== null) {
          await service.open(folder);
        }
      },
    });
    // The closest thing to LazyVim's project picker: switch to another folder.
    ctx.keymap.bind({ id: "workspace.openFolder.leader", keys: "leader f p", command: "workspace.openFolder", description: "Projects" });
    void startingRepository().then((path) => service.restore(path));
  },
};
