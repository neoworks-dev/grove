<!--
  The header's middle pill with the opened folder's name on it, in place of the generic title.
  Pressing it opens the command palette like the pill it replaces, or the file finder when there is no palette.
-->
<script lang="ts">
  import { useKernel } from "../../kernel/kernel";
  import CommandCenter from "../header/CommandCenter.svelte";
  import { openPalette } from "../header/openPalette";
  import type { WorkspaceService } from "./service";

  let { workspace, fallbackLabel }: { workspace: WorkspaceService; fallbackLabel: string } = $props();

  const kernel = useKernel();
  const folderName = $derived(workspace.folderName());

  /** The opened folder's name (the repository's, for its root), or the header's own title while none is open. */
  const label = $derived(folderName === null ? fallbackLabel : folderName);
</script>

<CommandCenter {label} onpress={() => openPalette(kernel)} />
