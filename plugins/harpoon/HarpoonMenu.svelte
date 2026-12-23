<!--
  The quick menu: the worktree's marks, numbered, over the window. It holds the keyboard while
  open: j and k or the arrows move, Enter or a digit opens, Ctrl+V and Ctrl+X open in a split,
  d or Delete removes, Shift+J and Shift+K reorder, and Escape, q or space h close it. Rows can
  also be dragged up and down. The drag is made of pointer events, since svelte-gpui's
  `Draggable` panics inside an overlay ("cannot call defer_draw during deferred drawing").
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { List, Text, View, type KeyEvent, type PointerEvent } from "@neoworks/svelte-gpui/ui";
  import { activeIconSet, iconForFile } from "../explorer/fileIcons";
  import FileIconView from "../explorer/FileIconView.svelte";
  import Modal from "../frame/Modal.svelte";
  import { colors, fontSize, overlayPanel, radius } from "../theme/tokens";
  import type { Mark } from "./model";
  import type { HarpoonService } from "./service";

  const ROW_HEIGHT = 28;
  /** The most rows shown before the list scrolls. */
  const VISIBLE_ROWS = 12;
  /** Pixels the pointer moves before a press on a row is a drag rather than a click. */
  const DRAG_THRESHOLD = 4;

  let { harpoon }: { harpoon: HarpoonService } = $props();

  const open = $derived(harpoon.isMenuOpen());
  const marks = $derived(harpoon.marks());
  let highlighted = $state(0);
  /** Whether space was the last key, so an h after it closes, as the key that opened the menu. */
  let leaderTyped = false;
  /** The row pressed, where the pointer went down, and the slot it would land in once it has moved. */
  let drag = $state<{ from: number; startY: number; to: number; moved: boolean } | null>(null);
  let panel: ReturnType<typeof View> | undefined = $state();
  let list: ReturnType<typeof List<Mark>> | undefined = $state();

  // Each opening starts on the open file's row, with the keyboard.
  $effect(() => {
    if (!open || panel === undefined) {
      return;
    }
    panel.focus();
  });

  $effect(() => {
    if (open) {
      // Read once: reordering changes the open file's slot and must not take the highlight along.
      highlighted = untrack(() => Math.max(harpoon.currentSlot(), 0));
      leaderTyped = false;
      drag = null;
    }
  });

  /** The row the highlight is on, inside the list even after rows went. */
  const selected = $derived(Math.max(Math.min(highlighted, marks.length - 1), 0));

  /** Puts the highlight on a row, if there is one there, and keeps it in view. */
  function highlight(slot: number): void {
    if (slot < 0 || slot >= marks.length) {
      return;
    }
    highlighted = slot;
    list?.scrollToIndex(slot, { align: "nearest" });
  }

  /** Moves the highlighted mark one place up or down, the highlight going with it. */
  function reorder(step: 1 | -1): void {
    const target = selected + step;
    if (target < 0 || target >= marks.length) {
      return;
    }
    harpoon.move(selected, target);
    highlight(target);
  }

  /** Closes the menu and shows a slot's file; an empty slot leaves the menu as it is. */
  function choose(slot: number): void {
    if (slot >= marks.length) {
      return;
    }
    harpoon.closeMenu();
    void harpoon.goTo(slot);
  }

  /** Closes the menu and shows the highlighted file in a new pane. */
  function chooseInSplit(direction: "row" | "column"): void {
    if (marks.length === 0) {
      return;
    }
    const slot = selected;
    harpoon.closeMenu();
    void harpoon.openInSplit(slot, direction);
  }

  /** What a key does in the menu, or null for a key it has no use for. */
  function actionFor(event: KeyEvent): (() => void) | null {
    if (event.ctrl) {
      if (event.key === "v") {
        return () => chooseInSplit("row");
      }
      if (event.key === "x") {
        return () => chooseInSplit("column");
      }
      return null;
    }
    const key = event.key;
    if (event.shift && (key === "J" || key === "j" || key === "ArrowDown")) {
      return () => reorder(1);
    }
    if (event.shift && (key === "K" || key === "k" || key === "ArrowUp")) {
      return () => reorder(-1);
    }
    if (key === "j" || key === "ArrowDown") {
      return () => highlight(selected + 1);
    }
    if (key === "k" || key === "ArrowUp") {
      return () => highlight(selected - 1);
    }
    if (key === "Enter") {
      return () => choose(selected);
    }
    if (key === "d" || key === "Delete") {
      return () => harpoon.removeSlot(selected);
    }
    if (key === "Escape" || key === "q" || (key === "h" && leaderTyped)) {
      return () => harpoon.closeMenu();
    }
    if (/^[1-9]$/.test(key)) {
      return () => choose(Number(key) - 1);
    }
    return null;
  }

  /** Acts on a key, and keeps it from the app. */
  function onKey(event: KeyEvent): void {
    const action = actionFor(event);
    leaderTyped = event.key === " " || event.key === "Space";
    if (action === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  /** Starts a press on a row, which the release makes a click or a drop. */
  function pressRow(slot: number, event: PointerEvent): void {
    drag = { from: slot, startY: event.windowY, to: slot, moved: false };
  }

  /** Follows a pressed row to the slot the pointer is over. */
  function dragRow(event: PointerEvent): void {
    if (drag === null) {
      return;
    }
    const distance = event.windowY - drag.startY;
    if (Math.abs(distance) >= DRAG_THRESHOLD) {
      drag.moved = true;
    }
    drag.to = Math.max(0, Math.min(drag.from + Math.round(distance / ROW_HEIGHT), marks.length - 1));
  }

  /** Ends a press: a row that did not move opens its file, a dragged one lands where it is. */
  function releaseRow(): void {
    const released = drag;
    drag = null;
    if (released === null) {
      return;
    }
    if (!released.moved) {
      choose(released.from);
      return;
    }
    harpoon.move(released.from, released.to);
    highlight(released.to);
  }

  /** The file name of a mark. */
  function nameOf(mark: Mark): string {
    return mark.path.slice(mark.path.lastIndexOf("/") + 1);
  }

  /** The folder a mark's file is in, relative to the worktree when it is inside it. */
  function folderOf(mark: Mark): string {
    let path = mark.path;
    const worktreePath = harpoon.worktreePath();
    if (worktreePath !== null && path.startsWith(`${worktreePath}/`)) {
      path = path.slice(worktreePath.length + 1);
    }
    return path.slice(0, Math.max(path.lastIndexOf("/"), 0));
  }

  /** The background of a row: raised while it is the highlighted one. */
  function rowBackground(slot: number): string {
    if (drag !== null && drag.moved && slot === drag.to) {
      return colors.blueGlow;
    }
    if (slot === selected) {
      return colors.hover;
    }
    return "transparent";
  }

  /** The colour of a row's file name: faded when the file is gone. */
  function nameColor(mark: Mark): string {
    if (harpoon.isMissing(mark.path)) {
      return colors.dim;
    }
    return colors.text;
  }
</script>

{#if open}
  <Modal top={96} onclose={() => harpoon.closeMenu()}>
    <View
      bind:this={panel}
      focusable
      onkey={onKey}
      onpress={() => panel?.focus()}
      style={{ ...overlayPanel, width: 560, maxWidth: "94%", paddingY: 0, overflow: "hidden", cursor: "default" }}
    >
      <Text style={{ paddingX: 14, paddingY: 8, fontSize: fontSize.xs, color: colors.muted, borderBottomWidth: 1, borderColor: colors.line }}>Harpoon</Text>
      {#if marks.length === 0}
        <Text style={{ padding: 14, fontSize: fontSize.xs, color: colors.dim }}>No marked files. Mark the open one with Space H or from the command palette.</Text>
      {:else}
        <List bind:this={list} items={marks} rowHeight={ROW_HEIGHT} key={(mark) => mark.path} style={{ height: Math.min(marks.length, VISIBLE_ROWS) * ROW_HEIGHT, marginY: 4 }}>
          {#snippet row(mark, slot)}
            <View
              style={{ direction: "row", align: "center", gap: 8, height: ROW_HEIGHT, marginX: 4, paddingX: 10, radius: radius.md, background: rowBackground(slot) }}
              buttons={["left"]}
              ondown={(event: PointerEvent) => pressRow(slot, event)}
              onmove={dragRow}
              onup={releaseRow}
            >
              <Text style={{ width: 16, shrink: 0, fontSize: fontSize.xxs, color: colors.dim }}>{slot + 1}</Text>
              <FileIconView icon={iconForFile(activeIconSet(), nameOf(mark))} size={14} fallbackColor={colors.dim} />
              <Text style={{ shrink: 1, minWidth: 0, nowrap: true, truncate: true, fontSize: fontSize.sm, color: nameColor(mark) }}>{nameOf(mark)}</Text>
              <Text style={{ flex: 1, minWidth: 0, nowrap: true, truncate: true, fontSize: fontSize.xxs, color: colors.dim }}>{folderOf(mark)}</Text>
              {#if harpoon.isMissing(mark.path)}
                <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: colors.red }}>missing</Text>
              {:else}
                <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: colors.dim }}>:{mark.line + 1}</Text>
              {/if}
            </View>
          {/snippet}
        </List>
      {/if}
      <Text style={{ paddingX: 14, paddingY: 6, fontSize: fontSize.xxs, color: colors.dim, borderTopWidth: 1, borderColor: colors.line }}>
        Enter open · d remove · Shift+J/K move · Ctrl+V/X split · Esc close
      </Text>
    </View>
  </Modal>
{/if}
