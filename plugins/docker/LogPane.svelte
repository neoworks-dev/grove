<!--
  A container's log as it is followed: its colours, a search that steps through the matching
  lines, following the end, wrapping and copying. Lines from stderr carry a red mark.
-->
<script lang="ts">
  import { Input, List, Scroll, Text, View, type ScrollPosition } from "@neoworks/svelte-gpui/ui";
  import arrowLineDown from "@phosphor-icons/core/regular/arrow-line-down.svg";
  import arrowUp from "@phosphor-icons/core/regular/arrow-up.svg";
  import arrowDown from "@phosphor-icons/core/regular/arrow-down.svg";
  import copy from "@phosphor-icons/core/regular/copy.svg";
  import magnifyingGlass from "@phosphor-icons/core/regular/magnifying-glass.svg";
  import textAlignJustify from "@phosphor-icons/core/regular/text-align-justify.svg";
  import { untrack } from "svelte";
  import { activeTerminalTheme } from "../theme/terminalTheme";
  import { colors, fontSize, radius } from "../theme/tokens";
  import { ansiRuns, plainText, wrapRuns, type AnsiColor, type Run } from "./ansi";
  import IconAction from "./IconAction.svelte";
  import type { LogLine } from "./logs";
  import type { LogView } from "./service";

  interface Props {
    log: LogView;
    lines: LogLine[];
    /** The positions of the lines that hold the search. */
    matches: number[];
    width: number;
    focusRequested: boolean;
    onfocused: () => void;
    ontyping: (typing: boolean) => void;
    onsearch: (search: string) => void;
    onstep: (step: number) => void;
    onfollow: (follow: boolean) => void;
    onwrap: () => void;
    oncopy: () => void;
    onleave: () => void;
  }

  let { log, lines, matches, width, focusRequested, onfocused, ontyping, onsearch, onstep, onfollow, onwrap, oncopy, onleave }: Props =
    $props();

  const LINE_HEIGHT = 17;
  /** The width of a character of the mono font at this size, to size unwrapped lines. */
  const CHARACTER_WIDTH = 6.7;

  let list: ReturnType<typeof List> | undefined = $state();
  let field: Input | undefined = $state();

  /** The position of the current match in the lines, or -1. */
  const current = $derived.by(() => {
    if (matches.length === 0) {
      return -1;
    }
    return matches[Math.min(log.match, matches.length - 1)];
  });

  const contentWidth = $derived.by(() => {
    let longest = 0;
    for (const line of lines) {
      longest = Math.max(longest, plainText(line.text).length);
    }
    return Math.max(width, longest * CHARACTER_WIDTH + 32);
  });

  const matchText = $derived.by(() => {
    if (log.search === "") {
      return "";
    }
    if (matches.length === 0) {
      return "no match";
    }
    return `${Math.min(log.match, matches.length - 1) + 1}/${matches.length}`;
  });

  $effect(() => {
    if (focusRequested && field !== undefined) {
      untrack(() => {
        field?.focus();
        onfocused();
      });
    }
  });

  // The current match comes into sight.
  $effect(() => {
    const at = current;
    if (at >= 0 && list !== undefined) {
      untrack(() => list?.scrollToIndex(at, { align: "center" }));
    }
  });

  // Turning follow on goes to the end.
  $effect(() => {
    if (log.follow && list !== undefined) {
      untrack(() => list?.scrollToIndex(Math.max(0, lines.length - 1), { align: "end" }));
    }
  });

  /** Where the list was scrolled to last. */
  let lastOffset = 0;

  /**
   * Scrolling up stops following, and coming back to the end takes it up again. A position short
   * of the end alone says nothing: a list that was just built or has grown is there too.
   */
  function scrolled(position: ScrollPosition): void {
    if (position.y >= position.maxY - LINE_HEIGHT) {
      onfollow(true);
    } else if (position.y < lastOffset) {
      onfollow(false);
    }
    lastOffset = position.y;
  }

  /** A line as the rows it is drawn in: one, or several when wrapping. */
  function rowsOf(text: string): Run[][] {
    const runs = ansiRuns(text);
    if (!log.wrap) {
      return [runs];
    }
    // The mark, the gap after it and the right padding take 16 pixels.
    return wrapRuns(runs, Math.floor((width - 16) / CHARACTER_WIDTH));
  }

  /** A palette number or a written colour as a colour. */
  function colorOf(value: AnsiColor): string {
    if (typeof value === "number") {
      return activeTerminalTheme().ansi[value];
    }
    return value;
  }

  /** The style of a run of a line. */
  function styleOf(run: Run) {
    const style: { color?: string; background?: string; fontWeight?: "bold"; opacity?: number } = {};
    if (run.color !== null) {
      style.color = colorOf(run.color);
    }
    if (run.background !== null) {
      style.background = colorOf(run.background);
    }
    if (run.bold) {
      style.fontWeight = "bold";
    }
    if (run.dim) {
      style.opacity = 0.6;
    }
    return style;
  }

  /** The mark behind a matching line, stronger on the current one. */
  function backgroundOf(number: number): string {
    if (current >= 0 && lines[current]?.number === number) {
      return colors.blueGlow;
    }
    if (log.search !== "" && matchNumbers.has(number)) {
      return colors.hover;
    }
    return "transparent";
  }

  const matchNumbers = $derived(new Set(matches.map((at) => lines[at]?.number)));

  /** The bar at the start of a line of stderr. */
  function markOf(line: LogLine): string {
    if (line.source === "error") {
      return colors.red;
    }
    return "transparent";
  }
</script>

{#snippet logLine(entry: LogLine)}
  <View style={{ direction: "row", gap: 6, paddingRight: 8, background: backgroundOf(entry.number), minHeight: LINE_HEIGHT }}>
    <View style={{ width: 2, shrink: 0, background: markOf(entry) }} />
    <View style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
      {#each rowsOf(entry.text) as runs, at (at)}
        <Text pre style={{ fontFamily: "mono", fontSize: fontSize.xxs, lineHeight: LINE_HEIGHT, color: colors.text }}>
          {#each runs as run, index (index)}<Text style={styleOf(run)}>{run.text}</Text>{/each}
        </Text>
      {/each}
    </View>
  </View>
{/snippet}

<View style={{ flex: 1, minHeight: 0 }}>
  <View style={{ direction: "row", align: "center", gap: 2, shrink: 0, paddingX: 8, paddingY: 4, borderBottomWidth: 1, borderColor: colors.lineFaint }}>
    <View style={{ direction: "row", align: "center", gap: 6, flex: 1, minWidth: 0, height: 26, paddingX: 8, radius: radius.sm, background: colors.input, borderWidth: 1, borderColor: colors.line }}>
      {#if width >= 360}
        <Input
          bind:this={field}
          value={log.search}
          placeholder="Search the log"
          oninput={(value: string) => onsearch(value)}
          onsubmit={() => onstep(-1)}
          onfocus={() => ontyping(true)}
          onblur={() => ontyping(false)}
          onkey={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onsearch("");
              onleave();
            }
          }}
          style={{ flex: 1, minWidth: 0, fontSize: fontSize.xs }}
        />
        <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: colors.dim }}>{matchText}</Text>
      {/if}
    </View>
    <IconAction icon={arrowUp} label="Previous match (N)" disabled={matches.length === 0} onpress={() => onstep(-1)} />
    <IconAction icon={arrowDown} label="Next match (n)" disabled={matches.length === 0} onpress={() => onstep(1)} />
    <IconAction icon={arrowLineDown} label="Follow (f)" active={log.follow} onpress={() => onfollow(!log.follow)} />
    <IconAction icon={textAlignJustify} label="Wrap lines (w)" active={log.wrap} onpress={onwrap} />
    <IconAction icon={copy} label="Copy the log (c)" onpress={oncopy} />
  </View>
  {#if lines.length === 0}
    <View style={{ padding: 16 }}>
      <Text style={{ fontSize: fontSize.xs, color: colors.dim }}>No output yet.</Text>
    </View>
  {:else if log.wrap}
    <List bind:this={list} items={lines} key={(entry: LogLine) => entry.number} estimatedRowHeight={LINE_HEIGHT} stickToEnd={log.follow} onscroll={scrolled} style={{ flex: 1, minHeight: 0, selectable: true }}>
      {#snippet row(entry: LogLine)}
        {@render logLine(entry)}
      {/snippet}
    </List>
  {:else}
    <Scroll horizontal style={{ flex: 1, minHeight: 0 }}>
      <View style={{ width: contentWidth, height: "100%" }}>
        <List bind:this={list} items={lines} key={(entry: LogLine) => entry.number} rowHeight={LINE_HEIGHT} stickToEnd={log.follow} onscroll={scrolled} style={{ flex: 1, minHeight: 0, selectable: true }}>
          {#snippet row(entry: LogLine)}
            {@render logLine(entry)}
          {/snippet}
        </List>
      </View>
    </Scroll>
  {/if}
  {#if log.ended !== null}
    <Text style={{ shrink: 0, paddingX: 12, paddingY: 4, fontSize: fontSize.xxs, color: colors.dim, borderTopWidth: 1, borderColor: colors.lineFaint }}>{log.ended}</Text>
  {/if}
</View>
