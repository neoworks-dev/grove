<!--
  The top of an open container, image, volume or network: the way back, the name and the actions,
  and for a container the Details and Logs tabs with its processor and memory use.
-->
<script lang="ts">
  import { Button, Text, View } from "@neoworks/svelte-gpui/ui";
  import arrowClockwise from "@phosphor-icons/core/regular/arrow-clockwise.svg";
  import arrowLeft from "@phosphor-icons/core/regular/arrow-left.svg";
  import arrowSquareOut from "@phosphor-icons/core/regular/arrow-square-out.svg";
  import play from "@phosphor-icons/core/regular/play.svg";
  import stop from "@phosphor-icons/core/regular/stop.svg";
  import terminalWindow from "@phosphor-icons/core/regular/terminal-window.svg";
  import trash from "@phosphor-icons/core/regular/trash.svg";
  import { colors, fontSize, radius } from "../theme/tokens";
  import IconAction from "./IconAction.svelte";
  import { portLabel, portUrl, sizeText, type ContainerRow, type Port } from "./model";
  import type { Detail, DetailTab } from "./service";

  interface Props {
    detail: Detail;
    /** The container's row, for the actions and ports; null for other things. */
    container: ContainerRow | null;
    busy: boolean;
    onback: () => void;
    ontab: (tab: DetailTab) => void;
    ontoggle: () => void;
    onrestart: () => void;
    onshell: () => void;
    onremove: () => void;
    onport: (port: Port) => void;
  }

  let { detail, container, busy, onback, ontab, ontoggle, onrestart, onshell, onremove, onport }: Props = $props();

  const running = $derived(container !== null && container.state === "running");
  const openPorts = $derived((container?.ports || []).filter((port) => portUrl(port) !== null));

  const usage = $derived.by(() => {
    if (detail.usage === null) {
      return "";
    }
    return `CPU ${detail.usage.cpu.toFixed(1)}%  ·  Memory ${sizeText(detail.usage.memory)} of ${sizeText(detail.usage.limit)}`;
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
  const subtitle = $derived.by(() => {
    if (container === null) {
      return "";
    }
    if (busy) {
      return "Working…";
    }
    return container.status;
  });

  /** The style of a tab, lit when it is the one shown. */
  function chip(active: boolean) {
    const base = { height: 22, paddingX: 8, align: "center", radius: radius.sm, fontSize: fontSize.xs } as const;
    if (active) {
      return { ...base, background: colors.elevated, color: colors.text };
    }
    return { ...base, background: "transparent", color: colors.muted };
  }
</script>

<View style={{ shrink: 0, gap: 4, paddingX: 8, paddingY: 6, borderBottomWidth: 1, borderColor: colors.lineFaint }}>
  <View style={{ direction: "row", align: "center", gap: 4 }}>
    <IconAction icon={arrowLeft} label="Back (Escape)" onpress={onback} />
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={{ truncate: true, minWidth: 0, fontSize: fontSize.sm, color: colors.text }}>{detail.name}</Text>
      {#if subtitle !== ""}
        <Text style={{ truncate: true, minWidth: 0, fontSize: fontSize.xxs, color: colors.dim }}>{subtitle}</Text>
      {/if}
    </View>
    {#if container !== null}
      <IconAction icon={toggleIcon} label={toggleLabel} disabled={busy} onpress={ontoggle} />
      <IconAction icon={arrowClockwise} label="Restart (r)" disabled={busy} onpress={onrestart} />
      <IconAction icon={terminalWindow} label="Shell (e)" disabled={!running} onpress={onshell} />
    {/if}
    <IconAction icon={trash} label="Remove (x)" danger disabled={busy} onpress={onremove} />
  </View>
  {#if container !== null}
    <View style={{ direction: "row", align: "center", gap: 4, wrap: true }}>
      <Button style={chip(detail.tab === "info")} hover={{ background: colors.hover }} onpress={() => ontab("info")}>
        <Text>Details</Text>
      </Button>
      <Button style={chip(detail.tab === "logs")} hover={{ background: colors.hover }} onpress={() => ontab("logs")}>
        <Text>Logs</Text>
      </Button>
      {#each openPorts as port (portLabel(port))}
        <Button
          style={{ direction: "row", gap: 4, height: 22, paddingX: 6, align: "center", radius: radius.sm, fontFamily: "mono", fontSize: fontSize.xxs, color: colors.blue }}
          hover={{ background: colors.blueGlow }}
          onpress={() => onport(port)}
        >
          <Text>{portLabel(port)} ↗</Text>
        </Button>
      {/each}
      {#if usage !== ""}
        <!-- The minimum width moves the figures to a row of their own instead of cutting them off. -->
        <Text style={{ flex: 1, minWidth: 250, truncate: true, textAlign: "right", fontFamily: "mono", fontSize: fontSize.xxs, color: colors.muted }}>{usage}</Text>
      {/if}
    </View>
  {/if}
</View>
