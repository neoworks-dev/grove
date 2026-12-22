<script lang="ts" module>
  /** The measured width of each message's longest line, by item, while the app runs. */
  const naturalWidths = new Map<string, number>();
  /**
   * The column's width as the last message measured it. A row built again as it scrolls back in
   * starts from it: from 0 it would draw without its bubble until its own measure arrives a frame
   * later, and the list, which had its height, would move everything under it twice.
   */
  let lastColumn = 0;
</script>

<script lang="ts">
  // The user's message in a bubble at the right, as wide as its text up to 80% of the column. A
  // long one is cut to a few lines until "Show full message" is pressed. Under it, the app it
  // came from when that is not this Grove, and, while the pointer is over the message, when it was
  // sent and a button to copy it.
  //
  // The bubble gets a definite width: text in a box that sizes to its content is measured on one
  // line and keeps that height after it wraps, which the list then trusts and overlaps the next
  // row. So the longest line is measured on its own first, unwrapped and out of sight. Ported from
  // neo-gui (neoworks-harness apps/gui, transcript/UserItem.svelte).
  import { untrack } from "svelte";
  import { Button, Text, View } from "@neoworks/svelte-gpui/ui";
  import type { Layout } from "@neoworks/svelte-gpui/ui";
  import type { ViewItem } from "@suite/protocol/types";
  import { paneZoom } from "../../layout/paneZoom";
  import { palette } from "../palette";
  import Component from "./Component.svelte";
  import { componentText, plainLines } from "./components";
  import { useChat } from "./context";
  import CopyButton from "./CopyButton.svelte";
  import { clockTime } from "./format";
  import ItemFrame from "./ItemFrame.svelte";
  import { chatView } from "./viewState";

  let { item }: { item: ViewItem } = $props();

  const p = palette;
  const chat = useChat();

  /** The bubble's padding on each side. */
  const PADDING = 12;
  /** A message longer than this many lines or characters is cut to `CUT` pixels. */
  const LONG_LINES = 8;
  const LONG_CHARS = 600;
  const CUT = 176;
  /** The most of the column the bubble takes. */
  const MOST_SHARE = 0.8;

  const longest = $derived(longestLine(plainLines(item.component)));
  // A row is built per item (the list is keyed by ref), so the item's ref does not change under it.
  let natural = $state<number | undefined>(untrack(() => naturalWidths.get(item.ref)));
  let column = $state(lastColumn);
  const zoom = paneZoom();

  const width = $derived(bubbleWidth(natural, column));
  const text = $derived(componentText(item.component));
  const long = $derived(text.split("\n").length > LONG_LINES || text.length > LONG_CHARS);
  const openKey = $derived(`${chat.sessionId}/message:${item.ref}`);
  const cut = $derived(long && !chatView.isOpened(openKey));
  const sent = $derived(chat.timeline().stamps.get(item.ref)?.first);
  /** The app the message came from ("photo-editor", "browser"); none for one typed in this Grove. */
  const source = $derived(chat.messageSource(item.label));
  let hover = $state(false);

  /** The longest of the message's lines, or undefined for a message that is not plain lines. */
  function longestLine(lines: string[] | undefined): string | undefined {
    if (lines === undefined) {
      return undefined;
    }
    let found = "";
    for (const line of lines) {
      if (line.length > found.length) {
        found = line;
      }
    }
    return found;
  }

  /** The bubble's width: its text's, up to its share of the column; the share until the text is measured. */
  function bubbleWidth(measured: number | undefined, available: number): number {
    const most = Math.floor(available * MOST_SHARE);
    if (measured === undefined) {
      return most;
    }
    return Math.min(Math.ceil(measured) + PADDING * 2 + 1, most);
  }

  /**
   * Keeps the measured width for when the row is built again as it scrolls back in. Measured in
   * window pixels, it is kept in the pane's units, which stay the same whatever the pane's zoom.
   */
  function remember(box: Layout): void {
    const units = box.width / zoom.zoom;
    naturalWidths.set(item.ref, units);
    natural = units;
  }

  /** Notes the column's width as the row is laid out, in the pane's units. */
  function measured(box: Layout): void {
    column = box.width / zoom.zoom;
    lastColumn = column;
  }
</script>

<ItemFrame gap={4}>
  <View style={{ gap: 4, paddingTop: 8 }} onresize={measured} onhover={(over: boolean) => (hover = over)}>
    {#if longest !== undefined && natural === undefined}
      <View style={{ position: "absolute", top: 0, left: 0, opacity: 0 }}>
        <Text style={{ nowrap: true }} onlayout={remember}>{longest}</Text>
      </View>
    {/if}
    <View style={{ direction: "row", justify: "end" }}>
      {#if column > 0}
        <View style={{ width, background: p.band, radius: p.radius.l, padding: PADDING, gap: 8 }}>
          <View style={{ maxHeight: cut ? CUT : undefined, overflow: "hidden" }}>
            <Component component={item.component} ref={item.ref} />
          </View>
          {#if long}
            <Button onpress={() => chatView.toggleOpened(openKey)} style={{ alignSelf: "start", fontSize: 12, color: p.muted }} hover={{ color: p.fg }}>
              <Text>{cut ? "Show full message" : "Show less"}</Text>
            </Button>
          {/if}
        </View>
      {/if}
    </View>
    <View style={{ direction: "row", justify: "end", align: "center", gap: 6, paddingRight: 4, minHeight: 22 }}>
      {#if source !== undefined}
        <Text style={{ color: p.muted, fontSize: 12 }}>{source}</Text>
      {/if}
      <View style={{ direction: "row", align: "center", gap: 4, opacity: hover ? 1 : 0, color: p.muted, selectable: false }}>
        {#if sent !== undefined}
          <Text style={{ fontSize: 12 }}>{clockTime(sent)}</Text>
        {/if}
        <CopyButton {text} size={22} />
      </View>
    </View>
  </View>
</ItemFrame>
