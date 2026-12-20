<!--
  The cards of a pull request's review threads, drawn over the text of an editor pane. The editor
  reserves blank rows under a thread's line (a block with a key) and says where they are; this
  lays each card over them: the thread's comments, and buttons to reply and to resolve. Replying
  and resolving write to GitHub, so each shows a confirmation in the card first. Enter asks to
  post a reply, and Esc goes back.
-->
<script lang="ts">
  import { Button, Input, Scroll, Text, View, type KeyEvent } from "@neoworks/svelte-gpui/ui";
  import { agoOf } from "../github/present";
  import { colors, fontSize, radius } from "../theme/tokens";
  import { EDITOR_LINE_HEIGHT } from "../review-comments/model";
  import { CONFIRM_ROWS, REPLY_ROWS, commentLines, threadIdOfBlockKey, threadTitle } from "./model";
  import type { ReviewThreadsService } from "./service";

  interface Props {
    threads: ReviewThreadsService;
    /** Where the editor says its lines and keyed blocks are, in pixels from the top left of the editor. */
    places: {
      textLeft: number;
      lineHeight: number;
      rows: { row: number; top: number }[];
      blocks: { key: string; top: number; height: number }[];
    };
    /** Space kept free at the right edge, for the minimap. */
    rightInset: number;
  }

  let { threads, places, rightInset }: Props = $props();

  const now = Date.now();

  /** The height of a card's header row; the card's border takes the rest of a row. */
  const HEADER_HEIGHT = EDITOR_LINE_HEIGHT - 2;

  let field = $state<{ focus(): void } | null | undefined>();
  let typed = $state("");

  // A new reply starts empty and takes the keyboard.
  $effect(() => {
    if (field === undefined || field === null) {
      return;
    }
    typed = "";
    field.focus();
  });

  /** The look of a small text button in a card. */
  const textButton = { height: HEADER_HEIGHT - 2, paddingX: 6, align: "center", radius: radius.sm, color: colors.dim, fontSize: fontSize.xxs } as const;
  const confirmButton = { height: HEADER_HEIGHT - 2, paddingX: 8, align: "center", radius: radius.sm, fontSize: fontSize.xxs, fontWeight: "bold", background: colors.accent, color: colors.inverse } as const;

  /** Enter asks to post the reply, Esc goes back. */
  function key(event: KeyEvent): void {
    if (event.key === "Enter" && !event.shift && !event.alt) {
      event.preventDefault();
      threads.setReplyText(typed);
      threads.askToPostReply();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      threads.cancel();
    }
  }

  /** The label of the button that resolves a thread, or opens it again. */
  function resolveLabel(resolved: boolean): string {
    if (resolved) {
      return "Unresolve";
    }
    return "Resolve";
  }

  /** The question a confirmation asks. */
  function questionOf(step: string, resolve: boolean): string {
    if (step === "confirm-reply") {
      return "Post this reply on GitHub?";
    }
    if (resolve) {
      return "Resolve this thread on GitHub?";
    }
    return "Open this thread again on GitHub?";
  }

  /** The label of the button that confirms. */
  function confirmLabel(step: string, resolve: boolean): string {
    if (step === "confirm-reply") {
      return "Post reply";
    }
    if (resolve) {
      return "Resolve";
    }
    return "Unresolve";
  }
</script>

{#each places.blocks as place (place.key)}
  {@const threadId = threadIdOfBlockKey(place.key)}
  {#if threadId !== null}
    {@const card = threads.cardOf(threadId)}
    {#if card !== null}
      <View
        style={{
          position: "absolute",
          top: place.top,
          left: places.textLeft,
          right: rightInset,
          height: place.height,
          paddingX: 8,
          background: colors.elevated,
          borderWidth: 1,
          borderColor: colors.lineStrong,
          radius: radius.md,
          overflow: "hidden",
        }}
      >
        <View style={{ direction: "row", align: "center", gap: 6, height: HEADER_HEIGHT }}>
          <Text style={{ fontSize: fontSize.xxs, color: colors.muted, flex: 1, truncate: true }}>{threadTitle(card.thread)}</Text>
          {#if card.thread.outdated}
            <Text style={{ fontSize: fontSize.xxs, color: colors.amber, shrink: 0 }}>Outdated</Text>
          {/if}
          {#if card.thread.resolved}
            <Text style={{ fontSize: fontSize.xxs, color: colors.green, shrink: 0 }}>Resolved</Text>
          {/if}
          <Button style={textButton} hover={{ background: colors.hover, color: colors.text }} onpress={() => threads.startReply(card.thread.id)}>
            <Text>Reply</Text>
          </Button>
          <Button style={textButton} hover={{ background: colors.hover, color: colors.text }} onpress={() => threads.askToResolve(card.thread.id)}>
            <Text>{resolveLabel(card.thread.resolved)}</Text>
          </Button>
        </View>
        {#each card.thread.comments as comment (comment.id)}
          <Text style={{ height: EDITOR_LINE_HEIGHT, lineHeight: EDITOR_LINE_HEIGHT, fontSize: fontSize.xxs, color: colors.muted, truncate: true }}>
            <Text style={{ color: colors.text, fontWeight: "bold" }}>{comment.author}</Text>
            {agoOf(comment.createdAt, now)}
          </Text>
          {#each commentLines(comment) as line}
            <Text style={{ height: EDITOR_LINE_HEIGHT, lineHeight: EDITOR_LINE_HEIGHT, fontSize: fontSize.sm, color: colors.text, truncate: true }}>{line}</Text>
          {/each}
        {/each}
        {#if card.interaction !== null && card.interaction.step === "reply" && place.height >= card.rows * EDITOR_LINE_HEIGHT - 1}
          <!-- The input is drawn once the editor has made the room, so the focus it takes is not taken back by the redraw. -->
          <View style={{ height: REPLY_ROWS * EDITOR_LINE_HEIGHT }}>
            <Text style={{ height: EDITOR_LINE_HEIGHT, lineHeight: EDITOR_LINE_HEIGHT, fontSize: fontSize.xxs, color: colors.dim }}>
              Enter asks to post, Shift+Enter breaks the line, Esc cancels
            </Text>
            <Scroll style={{ height: (REPLY_ROWS - 1) * EDITOR_LINE_HEIGHT }}>
              <Input
                bind:this={field}
                bind:value={typed}
                multiline
                rows={3}
                placeholder="Reply to this thread"
                style={{ color: colors.text, fontSize: fontSize.sm, lineHeight: EDITOR_LINE_HEIGHT }}
                oninput={(text) => threads.setReplyText(text)}
                onkey={key}
              />
            </Scroll>
          </View>
        {:else if card.interaction !== null && card.interaction.step !== "reply"}
          <View style={{ height: CONFIRM_ROWS * EDITOR_LINE_HEIGHT, gap: 2 }}>
            <Text style={{ height: EDITOR_LINE_HEIGHT, lineHeight: EDITOR_LINE_HEIGHT, fontSize: fontSize.sm, color: colors.text }}>
              {questionOf(card.interaction.step, card.interaction.resolve)}
            </Text>
            <View style={{ direction: "row", align: "center", gap: 8, height: EDITOR_LINE_HEIGHT }}>
              <Button style={confirmButton} disabled={card.interaction.running} onpress={() => void threads.confirm()}>
                <Text>{confirmLabel(card.interaction.step, card.interaction.resolve)}</Text>
              </Button>
              <Button style={textButton} hover={{ background: colors.hover, color: colors.text }} disabled={card.interaction.running} onpress={() => threads.cancel()}>
                <Text>Cancel</Text>
              </Button>
              {#if card.interaction.running}
                <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>Sending…</Text>
              {/if}
            </View>
          </View>
        {/if}
        {#if card.interaction !== null && card.interaction.message !== ""}
          <Text style={{ height: EDITOR_LINE_HEIGHT, lineHeight: EDITOR_LINE_HEIGHT, fontSize: fontSize.xxs, color: colors.red, truncate: true }}>{card.interaction.message}</Text>
        {/if}
      </View>
    {/if}
  {/if}
{/each}
