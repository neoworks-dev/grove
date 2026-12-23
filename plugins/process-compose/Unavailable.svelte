<!--
  What the pane says when it has no processes to list: the program is not installed, the worktree
  has no compose file, or the file does not load.
-->
<script lang="ts">
  import { Button, Text, View } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize, radius } from "../theme/tokens";

  interface Props {
    title: string;
    /** What to do about it. */
    hint: string;
    /** What the program said, or a command to run. */
    code: string;
    action: string;
    onaction: () => void;
  }

  let { title, hint, code, action, onaction }: Props = $props();
</script>

<View style={{ flex: 1, align: "center", justify: "center", gap: 10, padding: 24 }}>
  <Text style={{ fontSize: fontSize.sm, color: colors.text, textAlign: "center" }}>{title}</Text>
  <Text style={{ fontSize: fontSize.xs, color: colors.muted, textAlign: "center" }}>{hint}</Text>
  {#if code !== ""}
    <Text style={{ fontFamily: "mono", fontSize: fontSize.xs, color: colors.muted, paddingX: 10, paddingY: 6, radius: radius.sm, background: colors.input, selectable: true }}>{code}</Text>
  {/if}
  <Button
    style={{ paddingX: 12, height: 26, align: "center", radius: radius.sm, background: colors.hover, color: colors.text, fontSize: fontSize.xs }}
    hover={{ background: colors.raised }}
    onpress={onaction}
  >
    <Text>{action}</Text>
  </Button>
</View>
