<!--
  One session in a list of sessions: a spinner while it runs, its title, how long ago it was active
  and the latest thing said. The sessions view and the pane's overview both draw their rows with it.
  With `detailed` the line under the title also names the harness and where the session stands.
-->
<script lang="ts">
  import { View, Text } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize } from "../theme/tokens";
  import Spinner from "./chat/Spinner.svelte";
  import { age, previewOf, sessionTitle, statusOf, type SessionRowData, type SessionStatus } from "./sessions";

  interface Props {
    row: SessionRowData;
    /** A pane shows this session. */
    shown: boolean;
    /** The keyboard is on this row. */
    highlighted?: boolean;
    /** The pane this list is in shows this session; marked with a dot while it is not running. */
    current?: boolean;
    /** The time the age is counted to. */
    now: number;
    /** Names the harness and the status in front of the preview. */
    detailed?: boolean;
    onpress: () => void;
  }

  let { row, shown, highlighted = false, current = false, now, detailed = false, onpress }: Props = $props();

  const info = $derived(row.info);
  const status = $derived(statusOf(info));
  const preview = $derived(previewOf(info));
  const harness = $derived.by(() => {
    if (info.harness === undefined) {
      return "";
    }
    return info.harness;
  });

  /** The status's colour: the accent for what wants the user, quiet for the rest. */
  function statusColor(value: SessionStatus): string {
    if (value === "asking" || value === "running") {
      return colors.accent;
    }
    return colors.dim;
  }

  /** The background of the row: the keyboard's row, or the row of a session a pane shows. */
  function background(): string {
    if (highlighted || shown) {
      return colors.elevated;
    }
    return "transparent";
  }
</script>

<View
  style={{
    direction: "row",
    gap: 8,
    paddingLeft: row.child ? 24 : 12,
    paddingRight: 12,
    paddingY: 6,
    background: background(),
    cursor: "pointer",
  }}
  hover={{ background: colors.hover }}
  {onpress}
>
  <View style={{ width: 12, shrink: 0, color: colors.accent }}>
    {#if info.state === "running"}
      <Spinner />
    {:else if current}
      <Text style={{ fontSize: fontSize.xxs }}>●</Text>
    {/if}
  </View>
  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
    <View style={{ direction: "row", gap: 6 }}>
      <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.sm, color: shown || highlighted ? colors.text : colors.muted }}>
        {row.child ? "↳ " : ""}{sessionTitle(info)}
      </Text>
      <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: colors.dim }}>{age(info.lastActivity, now)}</Text>
    </View>
    {#if detailed}
      <View style={{ direction: "row", gap: 6 }}>
        <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: colors.dim }}>{harness}</Text>
        <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: statusColor(status) }}>{status}</Text>
        {#if preview !== ""}
          <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.xxs, color: colors.dim }}>{preview}</Text>
        {/if}
      </View>
    {:else if preview !== ""}
      <Text style={{ truncate: true, minWidth: 0, fontSize: fontSize.xxs, color: colors.dim }}>{preview}</Text>
    {/if}
  </View>
</View>
