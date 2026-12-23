<!-- The way to a first folder, in an editor pane without a file. Draws nothing once a folder is open or opening. -->
<script lang="ts">
  import { Button, Text } from "@neoworks/svelte-gpui/ui";
  import { useKernel } from "../../kernel/kernel";
  import { colors, fontSize, radius } from "../theme/tokens";
  import type { WorkspaceService } from "./service";

  let { workspace }: { workspace: WorkspaceService } = $props();

  const kernel = useKernel();
</script>

{#if workspace.state() === "none"}
  <Button
    style={{ marginTop: 8, paddingX: 10, height: 26, radius: radius.sm, borderWidth: 1, borderColor: colors.line, color: colors.text, fontSize: fontSize.xs }}
    hover={{ background: colors.hover }}
    onpress={() => void kernel.commands.run("workspace.openFolder")}
  >
    <Text>Open Folder…</Text>
  </Button>
{/if}
