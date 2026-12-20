<script lang="ts">
  // The session's chat: its items as rows (rows.ts: a finished turn's work folded under "Worked
  // for", tool calls grouped, a reply split by block), each drawn by the renderer for its kind,
  // following the end as the agent writes. A thought is a row of its first line until thoughts are switched on.
  import { untrack } from "svelte";
  import { window } from "@neoworks/svelte-gpui";
  import { Button, Icon, Image, List, Text, View } from "@neoworks/svelte-gpui/ui";
  import type { Layout, ScrollPosition, WheelEvent } from "@neoworks/svelte-gpui/ui";
  import arrowDown from "@phosphor-icons/core/regular/arrow-down.svg";
  import type { ViewItem } from "@suite/protocol/types";
  import type { FileIconSource } from "../../explorer/fileIcons";
  import type { ChatSession } from "../chatSession";
  import { paneZoom } from "../../layout/paneZoom";
  import { palette } from "../palette";
  import { provideChat, provideColumn, provideIcons } from "./context";
  import { Follow } from "./follow";
  import FallbackItem from "./FallbackItem.svelte";
  import FoldRow from "./FoldRow.svelte";
  import MessageRow from "./MessageRow.svelte";
  import NoticeItem from "./NoticeItem.svelte";
  import ProseRow from "./ProseRow.svelte";
  import { buildRows, isAppNotice, splitMessages, type Row } from "./rows";
  import StoppedRow from "./StoppedRow.svelte";
  import TurnFilesRow from "./TurnFilesRow.svelte";
  import UserItem from "./UserItem.svelte";
  import { chatView } from "./viewState";
  import WorkingBar from "./WorkingBar.svelte";
  import { tokensLabel } from "./workingPhrases";
  import WorkRow from "./WorkRow.svelte";

  interface Props {
    session: ChatSession;
    /** What an empty chat says. */
    emptyText?: string;
    /** Where the list of a turn's changed files takes its icons from; without it there are none. */
    icons?: FileIconSource;
  }

  let { session, emptyText = "What to do first? Ask about this codebase, or start writing code.", icons }: Props = $props();

  const p = palette;
  /** The size of the button back to the end. */
  const END_BUTTON = 32;

  // The pane shows one session for its whole life: another session gets a new Chat.
  provideChat(untrack(() => session));
  provideIcons(untrack(() => icons));

  // What the rows are laid out in: the chat's own width, which is not the window's once the pane
  // shares it. Until the pane has been laid out, the window's width stands in. Both are window
  // pixels, so a zoomed pane's width is divided by its zoom to be in the units the rows are drawn in.
  let paneWidth = $state<number>();
  const zoom = paneZoom();
  provideColumn({
    get width() {
      if (paneWidth === undefined) {
        return window.size.width / zoom.zoom;
      }
      return paneWidth / zoom.zoom;
    },
  });

  /** The pane was laid out or resized. */
  function measured(box: Layout): void {
    paneWidth = box.width;
  }

  /** Whether the fold of a turn is open: a finished turn's work stays in sight until its row is pressed. */
  function isOpen(foldKey: string): boolean {
    // An agent's own chat has no events to tell its turns by, so nothing in it folds away.
    if (session.agent !== undefined || chatView.expanded) {
      return true;
    }
    return !chatView.isOpened(`${session.sessionId}/${foldKey}`);
  }

  // Thoughts stay in: a work row each, with a line of what it is about, shown in full while thoughts are on.
  const items = $derived(session.items().filter((item) => !isAppNotice(item)));
  const rows = $derived(
    splitMessages(
      buildRows({
        items,
        timeline: session.timeline(),
        cwd: session.directory(),
        running: session.running(),
        isOpen,
      }),
    ),
  );
  const tokens = $derived(tokensLabel(session.status().usage?.contextUsed));

  // The list is built anew when the window's width changes: a List that is resized keeps stale row
  // heights, so rows overlap (svelte-gpui #31). Until that is fixed, a resize returns the chat to its end.
  const width = $derived(window.size.width);

  let list = $state<{ scrollToIndex(index: number, options: { align: "end" }): void }>();

  // `stickToEnd` follows new rows only once the list is at its end, which a session that has just
  // been opened often is not, its rows taller than guessed. `follow` decides by what the user did
  // instead: the chat follows until they scroll up, and again once they are back at the end. A new
  // last row goes to the end, and once more after it is measured. `rows` is a new array whenever
  // anything the chat reads changes, which while idle is every frame, so following it went to the
  // end every frame and took every scroll back; a last row that grows the host keeps at the end.
  const follow = new Follow();
  /** Scrolled up from the end: the button back to it shows. `follow` itself is not reactive. */
  let away = $state(false);
  let startedAt: number | undefined;
  /** Which row is last, which changes only when one is added or another takes its place. */
  const lastRow = $derived.by(() => {
    if (rows.length === 0) {
      return "";
    }
    return `${rows.length}:${rows[rows.length - 1].key}`;
  });
  $effect(() => {
    if (lastRow === "") {
      return;
    }
    if (startedAt !== width) {
      startedAt = width;
      follow.reset();
      untrack(noticeFollow);
    }
    if (!follow.following) {
      return;
    }
    untrack(toLastRow);
    const frame = requestAnimationFrame(() => {
      if (follow.following) {
        toLastRow();
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  /** Shows the button back to the end once the chat no longer follows it. */
  function noticeFollow(): void {
    away = !follow.following;
  }

  /** Scrolls the last row into view. */
  function toLastRow(): void {
    if (list === undefined) {
      return;
    }
    follow.scrolledItself(Date.now());
    list.scrollToIndex(rows.length - 1, { align: "end" });
  }

  /** The list scrolled, by the user or as it grew. */
  function scrolled(position: ScrollPosition): void {
    follow.scrolled(position.y, position.maxY, Date.now());
    noticeFollow();
  }

  /** The user turned the wheel over the chat. */
  function wheeled(event: WheelEvent): void {
    follow.touched(Date.now(), event.dy);
    noticeFollow();
  }

  /** Back to the end of the chat, following it again. */
  function toEnd(): void {
    follow.reset();
    noticeFollow();
    toLastRow();
    requestAnimationFrame(toLastRow);
  }
</script>

{#snippet itemRow(item: ViewItem)}
  {#if item.kind === "user"}
    <UserItem {item} />
  {:else if item.kind === "notice"}
    <NoticeItem {item} />
  {:else}
    <FallbackItem {item} />
  {/if}
{/snippet}

{#if items.length === 0}
  <View style={{ flex: 1, align: "center", justify: "center", gap: p.space.l, padding: p.space.l }}>
    <Image src="assets/marmot/coder.webp" fit="contain" style={{ width: 160, height: 128 }} />
    <Text style={{ color: p.muted, textAlign: "center", maxWidth: 260 }}>{emptyText}</Text>
  </View>
{:else}
  <View style={{ flex: 1, minHeight: 0, selectable: true }} onresize={measured} onwheel={wheeled}>
    {#key width}
      <List bind:this={list} items={rows} key={(entry: Row) => entry.key} stickToEnd onscroll={scrolled} style={{ flex: 1, minHeight: 0, paddingTop: p.space.l }}>
        {#snippet row(entry: Row)}
          {#if entry.kind === "item"}
            {@render itemRow(entry.item)}
          {:else if entry.kind === "prose"}
            <ProseRow replyRef={entry.ref} block={entry.block} first={entry.first} label={entry.label} />
          {:else if entry.kind === "message"}
            <MessageRow item={entry.item} at={entry.at} split={entry.split} />
          {:else if entry.kind === "work"}
            <WorkRow key={entry.key} entries={entry.entries} live={entry.live} />
          {:else if entry.kind === "fold"}
            <FoldRow foldKey={entry.foldKey} open={entry.open} label={entry.label} />
          {:else if entry.kind === "stopped"}
            <StoppedRow label={entry.label} />
          {:else}
            <TurnFilesRow itemRef={entry.ref} list={entry.list} />
          {/if}
        {/snippet}
      </List>
    {/key}
    {#if away}
      <!-- Scrolled up: a button at the chat's foot back to the end. -->
      <Button
        onpress={toEnd}
        style={{
          position: "absolute",
          bottom: 12,
          left: Math.max(0, ((paneWidth ?? 0) - END_BUTTON) / 2),
          size: END_BUTTON,
          radius: END_BUTTON / 2,
          align: "center",
          justify: "center",
          background: p.elevated,
          borderWidth: 1,
          borderColor: p.border,
          color: p.fg,
        }}
        hover={{ background: p.hover }}
      >
        <Icon svg={arrowDown} size={16} />
      </Button>
    {/if}
  </View>
{/if}
{#if session.running()}
  <!-- Under the transcript, not in it, so it stays just above the composer however short the chat is. -->
  <WorkingBar {tokens} />
{/if}
