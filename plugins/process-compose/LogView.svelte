<!--
  The output of one process, with its colours: follow mode keeps the newest line in view, the
  search box jumps between matching lines, and what is shown can be copied or cleared.
-->
<script lang="ts">
  import { clipboard } from "@neoworks/svelte-gpui";
  import { Icon, Input, List, Text, View } from "@neoworks/svelte-gpui/ui";
  import arrowElbowDownLeft from "@phosphor-icons/core/regular/arrow-elbow-down-left.svg";
  import arrowLineDown from "@phosphor-icons/core/regular/arrow-line-down.svg";
  import caretDown from "@phosphor-icons/core/regular/caret-down.svg";
  import caretUp from "@phosphor-icons/core/regular/caret-up.svg";
  import copy from "@phosphor-icons/core/regular/copy.svg";
  import broom from "@phosphor-icons/core/regular/broom.svg";
  import magnifyingGlass from "@phosphor-icons/core/regular/magnifying-glass.svg";
  import { activeScheme } from "../theme/active";
  import { DARK_ANSI, LIGHT_ANSI } from "../theme/terminalTheme";
  import { colors, fontSize, radius } from "../theme/tokens";
  import { keepSpaces, plainText, segmentsOf, type Segment } from "./ansi";
  import IconButton from "./IconButton.svelte";
  import type { LogLine } from "./service";

  interface Props {
    lines: LogLine[];
    /** The words for an empty output. */
    empty: string;
    follow: boolean;
    onfollow: (follow: boolean) => void;
    onclear: () => void;
    /** A box took the keyboard or gave it back. */
    ontyping: (typing: boolean) => void;
  }

  let { lines, empty, follow, onfollow, onclear, ontyping }: Props = $props();

  const LINE_HEIGHT = 18;

  let needle = $state("");
  let wrap = $state(true);
  /** Which of the matching lines the search is at. */
  let position = $state(0);
  let copied = $state(false);
  let list: List<LogLine> | undefined = $state();

  const palette = $derived.by(() => {
    if (activeScheme() === "light") {
      return LIGHT_ANSI;
    }
    return DARK_ANSI;
  });

  /** The places in `lines` of the lines that contain what is searched for. */
  const matches = $derived.by(() => {
    const wanted = needle.toLowerCase();
    if (wanted === "") {
      return [];
    }
    const found: number[] = [];
    lines.forEach((line, index) => {
      if (plainText(line.text).toLowerCase().includes(wanted)) {
        found.push(index);
      }
    });
    return found;
  });
  const matchedIds = $derived(new Set(matches.map((index) => lines[index].id)));
  const currentId = $derived.by(() => {
    const index = matches[position];
    if (index === undefined) {
      return -1;
    }
    return lines[index].id;
  });
  const count = $derived.by(() => {
    if (needle === "") {
      return "";
    }
    if (matches.length === 0) {
      return "0/0";
    }
    return `${Math.min(position, matches.length - 1) + 1}/${matches.length}`;
  });

  /** Brings the match at a place among the matches into view, wrapping at both ends. */
  function show(at: number): void {
    if (matches.length === 0) {
      return;
    }
    position = (at + matches.length) % matches.length;
    onfollow(false);
    list?.scrollToIndex(matches[position], { align: "center" });
  }

  /** Searches again and goes to the newest match. */
  function search(text: string): void {
    needle = text;
    position = Math.max(0, matches.length - 1);
    show(position);
  }

  /** Turns follow mode on or off, going to the newest line when it goes on. */
  function toggleFollow(): void {
    onfollow(!follow);
    if (!follow) {
      return;
    }
    list?.scrollToIndex(lines.length - 1, { align: "end" });
  }

  // Follow mode that was just switched on starts at the end.
  $effect(() => {
    if (follow && list !== undefined && lines.length > 0) {
      list.scrollToIndex(lines.length - 1, { align: "end" });
    }
  });

  /** The height every row has while lines are not wrapped, so the list need not measure them. */
  const rowHeight = $derived.by(() => {
    if (wrap) {
      return undefined;
    }
    return LINE_HEIGHT;
  });

  /** A run of a line as it is put in the paragraph. */
  function shownText(segment: Segment): string {
    if (wrap) {
      return keepSpaces(segment.text);
    }
    return segment.text;
  }

  /** How a run of a line is drawn. */
  function segmentStyle(segment: Segment) {
    let color = colors.text;
    if (segment.color !== null) {
      color = segment.color;
    } else if (segment.dim) {
      color = colors.dim;
    }
    let fontWeight: "normal" | "bold" = "normal";
    if (segment.bold) {
      fontWeight = "bold";
    }
    return { color, fontWeight };
  }

  /** Where the list was last scrolled to. */
  let scrolledTo = 0;

  /**
   * Follows again once the end is reached, and stops when the person scrolls up from it. Only a
   * move upwards counts: the end also moves away when lines arrive.
   */
  function scrolled(at: { y: number; maxY: number }): void {
    const movedUp = at.y < scrolledTo - 1;
    scrolledTo = at.y;
    if (at.y >= at.maxY - 1) {
      if (!follow) {
        onfollow(true);
      }
      return;
    }
    if (follow && movedUp && at.y < at.maxY - LINE_HEIGHT * 2) {
      onfollow(false);
    }
  }

  /** Puts the whole output on the clipboard, without its colours. */
  async function copyAll(): Promise<void> {
    await clipboard.write(lines.map((line) => plainText(line.text)).join("\n"));
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  /** The look of a line: a match is marked, the one the search is at more strongly. */
  function lineStyle(id: number) {
    const base = { paddingX: 10, minHeight: LINE_HEIGHT } as const;
    if (id === currentId) {
      return { ...base, background: colors.blueGlow };
    }
    if (matchedIds.has(id)) {
      return { ...base, background: colors.elevated };
    }
    return base;
  }
</script>

<View style={{ flex: 1, minHeight: 0 }}>
  <View style={{ direction: "row", align: "center", gap: 4, shrink: 0, paddingX: 8, paddingY: 4, borderBottomWidth: 1, borderColor: colors.lineFaint }}>
    <View style={{ direction: "row", align: "center", gap: 6, flex: 1, minWidth: 0, height: 24, paddingX: 8, radius: radius.sm, background: colors.input }}>
      <Icon svg={magnifyingGlass} size={12} color={colors.dim} />
      <Input
        value={needle}
        placeholder="Search output"
        oninput={search}
        onsubmit={() => show(position - 1)}
        onfocus={() => ontyping(true)}
        onblur={() => ontyping(false)}
        style={{ flex: 1, minWidth: 0, fontSize: fontSize.xs }}
      />
      <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: colors.dim }}>{count}</Text>
    </View>
    <IconButton icon={caretUp} label="Previous match" disabled={matches.length === 0} onpress={() => show(position - 1)} />
    <IconButton icon={caretDown} label="Next match" disabled={matches.length === 0} onpress={() => show(position + 1)} />
    <IconButton icon={arrowLineDown} label="Follow new output" active={follow} onpress={toggleFollow} />
    <IconButton icon={arrowElbowDownLeft} label="Wrap long lines" active={wrap} onpress={() => (wrap = !wrap)} />
    <IconButton icon={copy} label="Copy output" disabled={lines.length === 0} onpress={() => void copyAll()} />
    <IconButton icon={broom} label="Clear output" disabled={lines.length === 0} onpress={onclear} />
  </View>
  {#if copied}
    <Text style={{ shrink: 0, paddingX: 10, paddingY: 2, fontSize: fontSize.xxs, color: colors.green }}>Copied {lines.length} lines</Text>
  {/if}
  {#if lines.length === 0}
    <View style={{ flex: 1, padding: 12 }}>
      <Text style={{ fontSize: fontSize.xs, color: colors.dim }}>{empty}</Text>
    </View>
  {:else}
    {#key wrap}
      <List
        bind:this={list}
        items={lines}
        {rowHeight}
        estimatedRowHeight={LINE_HEIGHT}
        stickToEnd={follow}
        key={(line: LogLine) => line.id}
        onscroll={scrolled}
        style={{ flex: 1, minHeight: 0, fontFamily: "mono", fontSize: fontSize.xs, lineHeight: LINE_HEIGHT, selectable: true }}
      >
        {#snippet row(line: LogLine)}
          <View style={lineStyle(line.id)}>
            <Text pre={!wrap} style={{ truncate: !wrap, overflowWrap: "anywhere", color: colors.text }}>{#each segmentsOf(line.text, palette) as segment, index (index)}<Text style={segmentStyle(segment)}>{shownText(segment)}</Text>{/each}</Text>
          </View>
        {/snippet}
      </List>
    {/key}
  {/if}
</View>
