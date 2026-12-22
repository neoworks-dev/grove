<!--
  The input a question to the agent is typed in, drawn over the blank rows the editor reserves
  under the selected lines (the block keyed `ask`). Enter sends, Shift-Enter breaks the line, and
  Esc cancels.
-->
<script lang="ts">
  import { Input, Scroll, Text, View, type KeyEvent } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize, radius } from "../theme/tokens";
  import { DRAFT_ROWS, EDITOR_LINE_HEIGHT } from "../review-comments/model";
  import { ASK_BLOCK_KEY, type AgentAskService } from "./service";

  interface Props {
    ask: AgentAskService;
    leafId: string;
    documentId: number;
    /** Where the editor says its keyed blocks are, in pixels from the top left of the editor. */
    places: {
      textLeft: number;
      blocks: { key: string; top: number; height: number }[];
    };
    /** Space kept free at the right edge, for the minimap. */
    rightInset: number;
  }

  let { ask, leafId, documentId, places, rightInset }: Props = $props();

  /** The height of the card's header row; the card's border takes the rest of a row. */
  const HEADER_HEIGHT = EDITOR_LINE_HEIGHT - 2;

  const range = $derived(ask.rangeIn(leafId, documentId));
  const place = $derived(places.blocks.find((block) => block.key === ASK_BLOCK_KEY));

  let field = $state<{ focus(): void } | null | undefined>();
  let typed = $state("");

  // A new input starts empty and takes the keyboard.
  $effect(() => {
    if (field === undefined || field === null) {
      return;
    }
    typed = "";
    field.focus();
  });

  // The service asks for the keyboard back when the person returns to an input they left.
  $effect(() => {
    if (ask.focusRequest() === 0) {
      return;
    }
    focusField();
  });

  /** Gives the input the keyboard, as a click anywhere on its card does. */
  function focusField(): void {
    if (field === undefined || field === null) {
      return;
    }
    field.focus();
  }

  /** Enter sends, Shift-Enter and Alt-Enter break the line, Esc cancels. */
  function key(event: KeyEvent): void {
    if (event.key === "Enter" && !event.shift && !event.alt) {
      event.preventDefault();
      ask.setText(typed);
      void ask.submit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      void ask.cancel();
    }
  }

  /** The lines the question is about, as people count them: "line 12" or "lines 12 to 14". */
  function rowsLabel(startRow: number, endRow: number): string {
    if (startRow === endRow) {
      return `line ${endRow + 1}`;
    }
    return `lines ${startRow + 1} to ${endRow + 1}`;
  }
</script>

{#if range !== null && place !== undefined}
  <View style={{ position: "absolute", top: place.top, left: places.textLeft, right: rightInset, height: place.height }}>
    <View
      style={{
        height: DRAFT_ROWS * EDITOR_LINE_HEIGHT,
        paddingX: 8,
        background: colors.elevated,
        borderWidth: 1,
        borderColor: colors.accent,
        radius: radius.md,
        overflow: "hidden",
        cursor: "text",
      }}
      onpress={focusField}
    >
      <View style={{ direction: "row", align: "center", gap: 6, height: HEADER_HEIGHT }}>
        <Text style={{ fontSize: fontSize.xxs, color: colors.muted, flex: 1, truncate: true }}>
          Ask the agent about {rowsLabel(range.startRow, range.endRow)}
        </Text>
        <Text style={{ fontSize: fontSize.xxs, color: colors.dim, shrink: 0 }}>Enter sends, Shift+Enter breaks the line, Esc cancels</Text>
      </View>
      <Scroll style={{ height: (DRAFT_ROWS - 1) * EDITOR_LINE_HEIGHT }}>
        <Input
          bind:this={field}
          bind:value={typed}
          multiline
          rows={3}
          placeholder="Ask or tell the agent something about these lines"
          style={{ color: colors.text, fontSize: fontSize.sm, lineHeight: EDITOR_LINE_HEIGHT }}
          oninput={(text) => ask.setText(text)}
          onfocus={() => ask.setTyping(true)}
          onblur={() => ask.setTyping(false)}
          onkey={key}
        />
      </Scroll>
    </View>
  </View>
{/if}
