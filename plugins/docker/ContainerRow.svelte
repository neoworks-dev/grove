<!--
  One container in the list: its state, name, health and age, and under them the image, the status
  and the published ports. The actions show on the row that is hovered or selected. A narrow pane
  keeps only start or stop.
-->
<script lang="ts">
  import { Button, Text, View } from "@neoworks/svelte-gpui/ui";
  import arrowClockwise from "@phosphor-icons/core/regular/arrow-clockwise.svg";
  import play from "@phosphor-icons/core/regular/play.svg";
  import stop from "@phosphor-icons/core/regular/stop.svg";
  import terminalWindow from "@phosphor-icons/core/regular/terminal-window.svg";
  import textAlignLeft from "@phosphor-icons/core/regular/text-align-left.svg";
  import trash from "@phosphor-icons/core/regular/trash.svg";
  import { activeTerminalTheme } from "../theme/terminalTheme";
  import { colors, fontSize, radius } from "../theme/tokens";
  import IconAction from "./IconAction.svelte";
  import { ageText, portLabel, portUrl, type ContainerRow, type Port } from "./model";

  interface Props {
    row: ContainerRow;
    height: number;
    selected: boolean;
    busy: boolean;
    /** The pane's width in pixels. */
    width: number;
    onopen: () => void;
    onlogs: () => void;
    ontoggle: () => void;
    onrestart: () => void;
    onshell: () => void;
    onremove: () => void;
    onport: (port: Port) => void;
  }

  let { row, height, selected, busy, width, onopen, onlogs, ontoggle, onrestart, onshell, onremove, onport }: Props = $props();

  let hovered = $state(false);

  /** Room for the five actions of a wide pane, or for the one of a narrow pane and the age. */
  const slotWidth = $derived.by(() => {
    if (width >= 520) {
      return 124;
    }
    return 24;
  });
  const running = $derived(row.state === "running");
  const showActions = $derived(selected || hovered);
  const age = $derived(ageText(row.created, Date.now()));
  const published = $derived(row.ports.filter((port) => port.publicPort !== null));

  const dotColor = $derived.by(() => {
    if (row.health === "unhealthy" || row.state === "dead") {
      return colors.red;
    }
    if (row.health === "starting" || row.state === "paused" || row.state === "restarting") {
      return activeTerminalTheme().ansi[3];
    }
    if (running) {
      return colors.green;
    }
    return colors.lineStrong;
  });
  const healthColor = $derived.by(() => {
    if (row.health === "healthy") {
      return colors.green;
    }
    if (row.health === "unhealthy") {
      return colors.red;
    }
    return activeTerminalTheme().ansi[3];
  });
  const toggleIcon = $derived.by(() => {
    if (running) {
      return stop;
    }
    return play;
  });
  const toggleLabel = $derived.by(() => {
    if (running) {
      return "Stop (s)";
    }
    return "Start (s)";
  });
  const background = $derived.by(() => {
    if (selected) {
      return colors.elevated;
    }
    return "transparent";
  });
  const detail = $derived.by(() => {
    let status = row.status;
    if (busy) {
      status = "Working…";
    }
    if (width < 420) {
      return status;
    }
    return `${row.image} · ${status}`;
  });
</script>

<View
  style={{ direction: "row", align: "center", gap: 8, height, paddingLeft: 14, paddingRight: 8, cursor: "pointer", background }}
  hover={{ background: colors.hover }}
  onhover={(value) => (hovered = value)}
  onpress={onopen}
>
  <View style={{ size: 8, radius: 4, shrink: 0, background: dotColor }} />
  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
    <View style={{ direction: "row", align: "center", gap: 6 }}>
      <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.sm, color: colors.text }}>{row.name}</Text>
      {#if row.health !== null}
        <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: healthColor }}>{row.health}</Text>
      {/if}
    </View>
    <View style={{ direction: "row", align: "center", gap: 6 }}>
      <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.xxs, color: colors.dim }}>{detail}</Text>
      {#if width >= 420}
        {#each published.slice(0, 3) as port (portLabel(port))}
          {#if portUrl(port) !== null}
            <Button
              style={{ shrink: 0, height: 15, paddingX: 4, align: "center", radius: radius.sm, fontFamily: "mono", fontSize: fontSize.xxs, color: colors.blue }}
              hover={{ background: colors.blueGlow }}
              onpress={() => onport(port)}
            >
              <Text>{portLabel(port)}</Text>
            </Button>
          {:else}
            <Text style={{ shrink: 0, fontFamily: "mono", fontSize: fontSize.xxs, color: colors.dim }}>{portLabel(port)}</Text>
          {/if}
        {/each}
      {/if}
    </View>
  </View>
  <!-- A slot of one width, so nothing left of it moves when the actions appear under the pointer. -->
  <View style={{ direction: "row", justify: "end", align: "center", shrink: 0, gap: 1, width: slotWidth }}>
    {#if showActions}
      <IconAction icon={toggleIcon} label={toggleLabel} disabled={busy} onpress={ontoggle} />
      {#if width >= 520}
        <IconAction icon={arrowClockwise} label="Restart (r)" disabled={busy} onpress={onrestart} />
        <IconAction icon={textAlignLeft} label="Logs (l)" onpress={onlogs} />
        <IconAction icon={terminalWindow} label="Shell (e)" disabled={!running} onpress={onshell} />
        <IconAction icon={trash} label="Remove (x)" danger disabled={busy} onpress={onremove} />
      {/if}
    {:else if width >= 360}
      <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>{age}</Text>
    {/if}
  </View>
</View>
