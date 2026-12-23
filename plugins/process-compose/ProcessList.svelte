<!--
  The processes of a project, filtered and grouped by namespace, and the keys that work on the
  selected one while the list has the keyboard.
-->
<script lang="ts">
  import { Icon, Input, List, Text, View, type KeyEvent } from "@neoworks/svelte-gpui/ui";
  import magnifyingGlass from "@phosphor-icons/core/regular/magnifying-glass.svg";
  import { untrack } from "svelte";
  import type { KeymapService } from "../../kernel/keymap/service";
  import { colors, fontSize, radius } from "../theme/tokens";
  import { formatMemory, formatUptime, listEntries, type ListEntry, type ProcessRow } from "./model";
  import { toneColor } from "./tone";

  interface Props {
    rows: ProcessRow[];
    selected: string;
    /** Set when a command asks for the keyboard to be in the list or in the filter. */
    filterRequested: boolean;
    onfilterfocused: () => void;
    onselect: (name: string) => void;
    /** Enter on a row, or a press on it: shows its detail. */
    onopen: (name: string) => void;
    /** A key the list does not use itself. Answers whether it was used. */
    onaction: (key: string) => boolean;
    ontyping: (typing: boolean) => void;
    keymap: KeymapService;
  }

  let { keymap, rows, selected, filterRequested, onfilterfocused, onselect, onopen, onaction, ontyping }: Props = $props();

  const ROW_HEIGHT = 44;
  const HEADING_HEIGHT = 24;

  let filter = $state("");
  let field: Input | undefined = $state();
  let area: { focus(): void } | undefined = $state();
  let list: List<ListEntry> | undefined = $state();

  const entries = $derived(listEntries(rows, filter));
  const names = $derived(entries.flatMap(namesIn));

  /** The process a line of the list names, if it names one. */
  function namesIn(entry: ListEntry): string[] {
    if (entry.kind === "process") {
      return [entry.row.name];
    }
    return [];
  }

  /** What keeps a line of the list apart from the others. */
  function keyOf(entry: ListEntry): string {
    if (entry.kind === "process") {
      return `process:${entry.row.name}`;
    }
    return `namespace:${entry.name}`;
  }

  $effect(() => {
    if (filterRequested && field !== undefined) {
      untrack(() => {
        field?.focus();
        onfilterfocused();
      });
    }
  });

  /** Takes the keyboard into the list. */
  export function focus(): void {
    area?.focus();
  }

  /** Moves the selection by a number of rows, stopping at the ends. */
  function move(step: number): void {
    if (names.length === 0) {
      return;
    }
    const current = names.indexOf(selected);
    const next = Math.min(names.length - 1, Math.max(0, current + step));
    onselect(names[next]);
    const index = entries.findIndex((entry) => entry.kind === "process" && entry.row.name === names[next]);
    list?.scrollToIndex(index, { align: "nearest" });
  }

  /** Takes the keys the list uses. The rest, and those of a begun key sequence, go to the keymap. */
  function keyed(event: KeyEvent): void {
    if (event.ctrl || event.alt || event.meta || keymap.isPending()) {
      return;
    }
    if (handled(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /** Does what a key means in the list and says whether it means something. */
  function handled(key: string): boolean {
    if (key === "j" || key === "ArrowDown") {
      move(1);
      return true;
    }
    if (key === "k" || key === "ArrowUp") {
      move(-1);
      return true;
    }
    if (key === "/") {
      field?.focus();
      return true;
    }
    if (key === "Enter" && selected !== "") {
      onopen(selected);
      return true;
    }
    return onaction(key);
  }

  /** The keys of the filter box: Enter and the arrows leave it for the list. */
  function filterKeyed(event: KeyEvent): void {
    if (event.key === "Escape") {
      filter = "";
      area?.focus();
      return;
    }
    if (event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      area?.focus();
      if (!names.includes(selected) && names.length > 0) {
        onselect(names[0]);
      }
    }
  }

  /** The second line of a row: what it waits for, or its figures. */
  function detailOf(row: ProcessRow): string {
    const parts: string[] = [];
    if (row.note !== "") {
      parts.push(row.note);
    }
    if (row.health !== "") {
      parts.push(row.health);
    }
    if (row.isRunning) {
      parts.push(`up ${formatUptime(row.uptime)}`, `${row.cpu.toFixed(1)}% CPU`, formatMemory(row.memory));
    }
    if (row.restarts > 0) {
      parts.push(`${row.restarts} restarts`);
    }
    if (row.exitCode !== null) {
      parts.push(`exit ${row.exitCode}`);
    }
    return parts.join(" · ");
  }

  /** The look of a row, lit when it is selected. */
  function rowStyle(name: string) {
    const base = { height: ROW_HEIGHT, paddingX: 10, justify: "center", gap: 2, cursor: "pointer" } as const;
    if (name === selected) {
      return { ...base, background: colors.hover };
    }
    return base;
  }
</script>

<View style={{ flex: 1, minHeight: 0 }}>
  <View style={{ direction: "row", align: "center", gap: 6, shrink: 0, height: 26, marginX: 8, marginY: 6, paddingX: 8, radius: radius.sm, background: colors.input, borderWidth: 1, borderColor: colors.line }}>
    <Icon svg={magnifyingGlass} size={13} color={colors.dim} />
    <Input
      bind:this={field}
      bind:value={filter}
      placeholder="Filter processes"
      onkey={filterKeyed}
      onfocus={() => ontyping(true)}
      onblur={() => ontyping(false)}
      style={{ flex: 1, minWidth: 0, fontSize: fontSize.xs }}
    />
  </View>
  <View bind:this={area} focusable onkey={keyed} style={{ flex: 1, minHeight: 0 }}>
    {#if entries.length === 0}
      <Text style={{ padding: 12, fontSize: fontSize.xs, color: colors.dim }}>No process matches.</Text>
    {:else}
      <List
        bind:this={list}
        items={entries}
        estimatedRowHeight={ROW_HEIGHT}
        key={keyOf}
        style={{ flex: 1, minHeight: 0 }}
      >
        {#snippet row(entry: ListEntry)}
          {#if entry.kind === "namespace"}
            <View style={{ height: HEADING_HEIGHT, paddingX: 10, justify: "center" }}>
              <Text style={{ fontSize: fontSize.xxs, color: colors.dim, fontWeight: "bold" }}>{entry.name}</Text>
            </View>
          {:else}
            <View
              style={rowStyle(entry.row.name)}
              hover={{ background: colors.hover }}
              onpress={() => {
                area?.focus();
                onopen(entry.row.name);
              }}
            >
              <View style={{ direction: "row", align: "center", gap: 8 }}>
                <View style={{ width: 8, height: 8, radius: 4, shrink: 0, background: toneColor(entry.row.tone) }}></View>
                <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.sm, color: colors.text }}>{entry.row.name}</Text>
                <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: toneColor(entry.row.tone) }}>{entry.row.status}</Text>
              </View>
              <Text style={{ paddingLeft: 16, truncate: true, fontSize: fontSize.xxs, color: colors.dim }}>{detailOf(entry.row)}</Text>
            </View>
          {/if}
        {/snippet}
      </List>
    {/if}
  </View>
</View>
