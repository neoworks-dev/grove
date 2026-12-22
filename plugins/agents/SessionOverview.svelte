<!--
  The overview of an agent pane: every session of the open repository, grouped by worktree, drawn
  with the rows of the sessions view plus each session's harness and status. The keyboard is on the
  list as it opens, on the session the pane came from: Up and Down (or k and j) move, Enter opens
  the session in this pane, Escape and Right go back to the session the pane showed.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { Button, Icon, List, Text, View } from "@neoworks/svelte-gpui/ui";
  import type { KeyEvent } from "@neoworks/svelte-gpui/ui";
  import arrowLeft from "@phosphor-icons/core/regular/arrow-left.svg";
  import plus from "@phosphor-icons/core/regular/plus.svg";
  import { colors, fontSize, radius } from "../theme/tokens";
  import SessionRow from "./SessionRow.svelte";
  import { listEntries, stepSession, type SessionEntry } from "./sessions";
  import type { AgentsService } from "./service";

  interface Props {
    agents: AgentsService;
    /** The session the pane showed when the overview opened. */
    current: string;
    /** A session was chosen. */
    onopen: (sessionId: string) => void;
    /** The overview was left without choosing one. */
    onback: () => void;
  }

  let { agents, current, onopen, onback }: Props = $props();

  const entries = $derived(listEntries(agents.groups()));
  const sessionCount = $derived(entries.filter((entry) => entry.kind === "session").length);

  let region: ReturnType<typeof View> | undefined = $state();
  let list: { scrollToIndex(index: number, options: { align: "nearest" | "center" }): void } | undefined = $state();
  /** The session the keyboard is on. */
  let selectedId = $state<string | null>(untrack(() => current));
  /** The time the ages are counted to; moves on while the overview is drawn. */
  let now = $state(Date.now());

  // The keyboard goes to the list when the overview opens, which also shows the session it came from.
  $effect(() => {
    region?.focus();
    const start = stepSession(untrack(() => entries), untrack(() => selectedId), 0);
    if (start !== null) {
      list?.scrollToIndex(start, { align: "center" });
    }
  });

  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });

  /** Moves the selection by `step` sessions and brings its row into view. */
  function move(step: number): void {
    const index = stepSession(entries, selectedId, step);
    if (index === null) {
      return;
    }
    selectedId = entries[index].key;
    list?.scrollToIndex(index, { align: "nearest" });
  }

  /** Opens the selected session, if there is one. */
  function openSelected(): void {
    if (selectedId === null) {
      return;
    }
    if (!entries.some((entry) => entry.kind === "session" && entry.key === selectedId)) {
      return;
    }
    onopen(selectedId);
  }

  /** The keys of the overview; the ones it does not use are left for the rest of the app. */
  function key(event: KeyEvent): void {
    if (event.ctrl || event.alt || event.meta || event.shift) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "j") {
      event.preventDefault();
      move(1);
      return;
    }
    if (event.key === "ArrowUp" || event.key === "k") {
      event.preventDefault();
      move(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      openSelected();
      return;
    }
    if (event.key === "Escape" || event.key === "ArrowRight") {
      event.preventDefault();
      onback();
    }
  }
</script>

<View bind:this={region} focusable onkey={key} style={{ flex: 1, minHeight: 0 }}>
  <View style={{ direction: "row", align: "center", gap: 4, height: 32, shrink: 0, paddingX: 4, borderBottomWidth: 1, borderColor: colors.line }}>
    <Button
      onpress={onback}
      style={{ size: 24, align: "center", justify: "center", radius: radius.sm, shrink: 0, color: colors.dim }}
      hover={{ background: colors.hover, color: colors.text }}
    >
      <Icon svg={arrowLeft} size={14} />
    </Button>
    <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.xs, color: colors.muted }}>All sessions · {sessionCount}</Text>
    <Button
      style={{ height: 22, paddingX: 6, gap: 4, align: "center", radius: radius.sm, color: colors.dim, fontSize: fontSize.xxs }}
      hover={{ background: colors.hover, color: colors.text }}
      onpress={() => void agents.newSession()}
    >
      <Icon svg={plus} size={12} />
      <Text>New session</Text>
    </Button>
  </View>
  <List bind:this={list} items={entries} key={(entry: SessionEntry) => entry.key} style={{ flex: 1, minHeight: 0 }}>
    {#snippet row(entry: SessionEntry)}
      {#if entry.kind === "group"}
        <View style={{ direction: "row", align: "center", gap: 6, paddingX: 12, paddingTop: 10, paddingBottom: 4 }}>
          <Text style={{ flex: 1, minWidth: 0, truncate: true, fontFamily: "mono", fontSize: fontSize.xxs, color: entry.group.selected ? colors.text : colors.dim }}>
            {entry.group.name}
          </Text>
        </View>
      {:else if entry.kind === "empty"}
        <Text style={{ paddingX: 12, paddingY: 4, fontSize: fontSize.xxs, color: colors.faint }}>No sessions here yet.</Text>
      {:else}
        <SessionRow
          row={entry.row}
          shown={false}
          current={entry.key === current}
          highlighted={entry.key === selectedId}
          {now}
          detailed
          onpress={() => onopen(entry.key)}
        />
      {/if}
    {/snippet}
  </List>
</View>
