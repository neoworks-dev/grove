<!--
  The detail side of the pane: the selected process with its actions, and under them its output
  or how it is configured.
-->
<script lang="ts">
  import { Button, Scroll, Text, View } from "@neoworks/svelte-gpui/ui";
  import arrowLeft from "@phosphor-icons/core/regular/arrow-left.svg";
  import arrowsClockwise from "@phosphor-icons/core/regular/arrows-clockwise.svg";
  import minus from "@phosphor-icons/core/regular/minus.svg";
  import play from "@phosphor-icons/core/regular/play.svg";
  import plus from "@phosphor-icons/core/regular/plus.svg";
  import stop from "@phosphor-icons/core/regular/stop.svg";
  import { colors, fontSize, radius } from "../theme/tokens";
  import { keepSpaces } from "./ansi";
  import IconButton from "./IconButton.svelte";
  import LogView from "./LogView.svelte";
  import type { ProcessRow } from "./model";
  import type { LogLine, ProcessDetails } from "./service";
  import { toneColor } from "./tone";

  interface Props {
    row: ProcessRow;
    details: ProcessDetails | null;
    lines: LogLine[];
    /** Whether a server runs, so the actions can be asked for. */
    running: boolean;
    replicas: number;
    tab: "output" | "info";
    follow: boolean;
    /** Whether the pane shows one column, so a way back to the list is needed. */
    narrow: boolean;
    onback: () => void;
    ontab: (tab: "output" | "info") => void;
    onfollow: (follow: boolean) => void;
    onstart: () => void;
    onstop: () => void;
    onrestart: () => void;
    onscale: (count: number) => void;
    onclear: () => void;
    ontyping: (typing: boolean) => void;
  }

  let { row, details, lines, running, replicas, tab, follow, narrow, onback, ontab, onfollow, onstart, onstop, onrestart, onscale, onclear, ontyping }: Props =
    $props();

  const emptyOutput = $derived.by(() => {
    if (!running) {
      return "Output appears once the project runs.";
    }
    if (row.note !== "") {
      return `No output. ${row.note}.`;
    }
    return "No output yet.";
  });

  const headerStatus = $derived.by(() => {
    if (narrow) {
      return "";
    }
    return row.status;
  });

  const caption = $derived.by(() => {
    if (!narrow) {
      return row.note;
    }
    if (row.note === "") {
      return row.status;
    }
    return `${row.status} · ${row.note}`;
  });

  /** The look of a tab, lit when it is shown. */
  function tabStyle(active: boolean) {
    const base = { height: 22, paddingX: 10, align: "center", radius: radius.sm, fontSize: fontSize.xs } as const;
    if (active) {
      return { ...base, background: colors.elevated, color: colors.text };
    }
    return { ...base, color: colors.muted };
  }

  /** A condition of a dependency, in words. */
  function conditionWords(condition: string): string {
    return condition.replaceAll("_", " ");
  }
</script>

<View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
  <View style={{ direction: "row", align: "center", gap: 6, height: 36, shrink: 0, paddingX: 8, borderBottomWidth: 1, borderColor: colors.lineFaint }}>
    {#if narrow}
      <IconButton icon={arrowLeft} label="Back to the list" onpress={onback} />
    {/if}
    <View style={{ width: 8, height: 8, radius: 4, shrink: 0, background: toneColor(row.tone) }}></View>
    <Text style={{ shrink: 0, maxWidth: 180, truncate: true, fontSize: fontSize.sm, color: colors.text }}>{row.name}</Text>
    <!-- One column has no room for the word beside the buttons, so it moves under them. -->
    <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.xxs, color: toneColor(row.tone) }}>{headerStatus}</Text>
    <IconButton icon={play} label="Start process (s)" disabled={!running || row.isRunning} onpress={onstart} />
    <IconButton icon={stop} label="Stop process (x)" disabled={!running || !row.isRunning} onpress={onstop} />
    <IconButton icon={arrowsClockwise} label="Restart process (r)" disabled={!running} onpress={onrestart} />
    <IconButton icon={minus} label="One copy fewer (-)" disabled={!running || replicas <= 1} onpress={() => onscale(replicas - 1)} />
    <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: colors.muted }}>×{replicas}</Text>
    <IconButton icon={plus} label="One copy more (+)" disabled={!running} onpress={() => onscale(replicas + 1)} />
  </View>
  <View style={{ direction: "row", align: "center", gap: 2, shrink: 0, paddingX: 8, paddingTop: 6 }}>
    <Button style={tabStyle(tab === "output")} hover={{ background: colors.hover }} onpress={() => ontab("output")}>
      <Text>Output</Text>
    </Button>
    <Button style={tabStyle(tab === "info")} hover={{ background: colors.hover }} onpress={() => ontab("info")}>
      <Text>Info</Text>
    </Button>
    <Text style={{ flex: 1, minWidth: 0, truncate: true, marginLeft: 8, fontSize: fontSize.xxs, color: colors.dim }}>{caption}</Text>
  </View>
  {#if tab === "output"}
    <!-- A list of its own for each process, so it does not keep the place it had in another one. -->
    {#key row.name}
      <LogView {lines} empty={emptyOutput} {follow} {onfollow} {onclear} {ontyping} />
    {/key}
  {:else if details === null}
    <Text style={{ padding: 12, fontSize: fontSize.xs, color: colors.dim }}>Loading…</Text>
  {:else}
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: 12, gap: 12, selectable: true }}>
        {#if details.description !== ""}
          <Text style={{ fontSize: fontSize.xs, color: colors.text }}>{details.description}</Text>
        {/if}
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>Command</Text>
          <View style={{ padding: 8, radius: radius.sm, background: colors.input, fontFamily: "mono", fontSize: fontSize.xs, color: colors.text }}>
            {#each details.command.trimEnd().split("\n") as commandLine, index (index)}
              <Text style={{ overflowWrap: "anywhere" }}>{keepSpaces(commandLine)}</Text>
            {/each}
          </View>
        </View>
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>Directory</Text>
          <Text style={{ overflowWrap: "anywhere", fontFamily: "mono", fontSize: fontSize.xs, color: colors.text }}>{details.directory}</Text>
        </View>
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>Depends on</Text>
          {#each details.dependencies as dependency (dependency.name)}
            <Text style={{ fontSize: fontSize.xs, color: colors.text }}>{dependency.name}, {conditionWords(dependency.condition)}</Text>
          {:else}
            <Text style={{ fontSize: fontSize.xs, color: colors.muted }}>Nothing</Text>
          {/each}
        </View>
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>Environment</Text>
          {#each details.environment as entry, index (index)}
            <Text style={{ fontFamily: "mono", fontSize: fontSize.xs, color: colors.text }}>{entry}</Text>
          {:else}
            <Text style={{ fontSize: fontSize.xs, color: colors.muted }}>Nothing set for this process</Text>
          {/each}
        </View>
      </View>
    </Scroll>
  {/if}
</View>
