<!--
  The top of a process pane: the compose file (a choice when there are several), how many
  processes run, and the buttons that start, stop and read the project again. Under it, what the
  person should know: changed files, a server Grove did not start, or a failed action.
-->
<script lang="ts">
  import { Button, Icon, Text, View } from "@neoworks/svelte-gpui/ui";
  import arrowClockwise from "@phosphor-icons/core/regular/arrow-clockwise.svg";
  import play from "@phosphor-icons/core/regular/play.svg";
  import stop from "@phosphor-icons/core/regular/stop.svg";
  import { colors, fontSize, radius } from "../theme/tokens";
  import IconButton from "./IconButton.svelte";
  import type { ProjectView } from "./service";

  interface Props {
    view: ProjectView;
    onstart: () => void;
    onstop: () => void;
    onreload: () => void;
    onpick: (file: string) => void;
  }

  let { view, onstart, onstop, onreload, onpick }: Props = $props();

  const running = $derived(view.status === "running" || view.status === "stopping");
  const summary = $derived.by(() => {
    if (view.status === "starting") {
      return "Starting…";
    }
    if (view.status === "stopping") {
      return "Stopping…";
    }
    if (view.status === "running") {
      const count = view.rows.filter((row) => row.isRunning).length;
      return `${count} of ${view.rows.length} running`;
    }
    return "Not running";
  });
  const reloadLabel = $derived.by(() => {
    if (running) {
      return "Read the compose files again";
    }
    return "Look again";
  });
  const canStart = $derived(view.status === "down" || view.status === "invalid");
  const choosable = $derived(!running && view.choices.length > 1);

  const action = { height: 24, paddingX: 10, gap: 5, align: "center", radius: radius.sm, shrink: 0, fontSize: fontSize.xs } as const;

  /** The look of a compose file in the choice, lit when it is picked. */
  function chip(name: string) {
    const base = { height: 22, paddingX: 8, align: "center", radius: radius.sm, fontSize: fontSize.xxs, fontFamily: "mono" } as const;
    if (name === view.file) {
      return { ...base, background: colors.elevated, color: colors.text };
    }
    return { ...base, color: colors.muted };
  }
</script>

<View style={{ shrink: 0, borderBottomWidth: 1, borderColor: colors.lineFaint }}>
  <View style={{ direction: "row", align: "center", gap: 8, height: 36, paddingX: 8 }}>
    <View style={{ flex: 1, minWidth: 0 }}>
      {#if view.file !== ""}
        <Text style={{ truncate: true, fontFamily: "mono", fontSize: fontSize.xs, color: colors.text }}>{view.file}</Text>
      {/if}
      <Text style={{ truncate: true, fontSize: fontSize.xxs, color: colors.dim }}>{summary}</Text>
    </View>
    {#if running}
      <Button style={{ ...action, background: colors.hover, color: colors.text }} hover={{ background: colors.raised }} disabled={view.status === "stopping"} onpress={onstop}>
        <Icon svg={stop} size={12} />
        <Text>Stop</Text>
      </Button>
    {:else}
      <Button style={{ ...action, background: colors.primary, color: colors.primaryFg }} disabled={!canStart} disabledStyle={{ background: colors.hover, color: colors.dim }} onpress={onstart}>
        <Icon svg={play} size={12} />
        <Text>Start</Text>
      </Button>
    {/if}
    <IconButton icon={arrowClockwise} label={reloadLabel} onpress={onreload} />
  </View>
  {#if choosable}
    <View style={{ direction: "row", wrap: true, gap: 4, paddingX: 8, paddingBottom: 6 }}>
      {#each view.choices as choice (choice.name)}
        <Button style={chip(choice.name)} hover={{ background: colors.hover }} onpress={() => onpick(choice.name)}>
          <Text>{choice.name}</Text>
        </Button>
      {/each}
    </View>
  {/if}
  {#if view.changed}
    <View style={{ direction: "row", align: "center", gap: 8, paddingX: 10, paddingBottom: 6 }}>
      <Text style={{ flex: 1, minWidth: 0, fontSize: fontSize.xs, color: colors.amber }}>The compose files changed. Reloading restarts the processes that differ.</Text>
      <Button style={{ ...action, background: colors.hover, color: colors.text }} hover={{ background: colors.raised }} onpress={onreload}>
        <Text>Reload</Text>
      </Button>
    </View>
  {/if}
  {#if view.external}
    <Text style={{ paddingX: 10, paddingBottom: 6, fontSize: fontSize.xxs, color: colors.dim }}>Attached to a server started outside Grove. It is stopped only when you press Stop.</Text>
  {/if}
  {#if view.notice !== ""}
    <Text style={{ paddingX: 10, paddingBottom: 6, fontSize: fontSize.xs, color: colors.red }}>{view.notice}</Text>
  {/if}
</View>
