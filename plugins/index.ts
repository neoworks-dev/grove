// The core plugins this bundle contains, by the name a profile row gives them. QuickJS loads one
// bundle, so every core plugin is imported here and the profile selects and configures them.

import type { PluginCatalog } from "../kernel/profile";
import { contentSearch } from "./content-search";
import { diff } from "./diff";
import { docker } from "./docker";
import { editor } from "./editor";
import { editorContextMenu } from "./editor-context-menu";
import { editorDiskSync } from "./editor-disk-sync";
import { editorPosition } from "./editor-position";
import { explorer } from "./explorer";
import { extensionsView } from "./extensions";
import { agents } from "./agents";
import { breadcrumbs } from "./breadcrumbs";
import { bufferPicker } from "./buffer-picker";
import { checkout } from "./checkout";
import { brokenEntry, failing } from "./failing";
import { filePicker } from "./file-picker";
import { frame } from "./frame";
import { gitChanges } from "./git-changes";
import { github } from "./github";
import { harpoon } from "./harpoon";
import { gitGutter } from "./git-gutter";
import { header } from "./header";
import { layout } from "./layout";
import { lsp } from "./lsp";
import { coreMenu, menus } from "./menus";
import { panel } from "./panel";
import { pullReview } from "./pull-review";
import { reviewComments } from "./review-comments";
import { agentAsk } from "./agent-ask";
import { reviewThreads } from "./review-threads";
import { picker } from "./picker";
import { placeholderPanel } from "./placeholders";
import { palette } from "./palette";
import { processCompose } from "./process-compose";
import { rails } from "./rails";
import { ripgrep } from "./ripgrep";
import { settingsView } from "./settings";
import { sidebar } from "./sidebar";
import { statusbar } from "./statusbar";
import { terminal } from "./terminal";
import { tour } from "./tour";
import { workspace } from "./workspace";
import { worktreeFiles } from "./worktree-files";
import { worktrees } from "./worktrees";
import { coreThemes, theme, themePicker } from "./theme";
import { whichKey } from "./which-key";

export const corePlugins: PluginCatalog = {
  frame,
  header,
  menus,
  "core-menu": coreMenu,
  theme,
  "core-themes": coreThemes,
  "theme-picker": themePicker,
  palette,
  picker,
  ripgrep,
  "file-picker": filePicker,
  "buffer-picker": bufferPicker,
  "content-search": contentSearch,
  "settings-view": settingsView,
  "which-key": whichKey,
  rails,
  sidebar,
  statusbar,
  panel,
  layout,
  editor,
  breadcrumbs,
  "editor-context-menu": editorContextMenu,
  "editor-position": editorPosition,
  "editor-disk-sync": editorDiskSync,
  diff,
  "git-gutter": gitGutter,
  "review-comments": reviewComments,
  "agent-ask": agentAsk,
  "review-threads": reviewThreads,
  lsp,
  "git-changes": gitChanges,
  "worktree-files": worktreeFiles,
  workspace,
  explorer,
  harpoon,
  worktrees,
  checkout,
  "pull-review": pullReview,
  "extensions-view": extensionsView,
  agents,
  github,
  "process-compose": processCompose,
  terminal,
  docker,
  tour,
  "placeholder-panel": placeholderPanel,
  failing,
  "broken-entry": brokenEntry,
};
