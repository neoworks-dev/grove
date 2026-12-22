<!--
  The box on an open pull request's page for reviewing it: a text for the review as a whole, the
  comments written on lines in the editor that it would carry, and the three ways to submit it.
  Pressing one asks for a confirmation at the foot of the page; nothing is sent from here.
-->
<script lang="ts">
  import { Button, Input, Text, View } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize, radius } from "../theme/tokens";
  import type { ReviewEvent } from "./model";
  import { commentPlace, commentPreview, reviewEventWord } from "./present";
  import type { ReviewDraftComment } from "./service";

  interface Props {
    /** What the review says as a whole. */
    body: string;
    /** The comments on lines it would carry. */
    comments: readonly ReviewDraftComment[];
    /** Whether a write is waiting for a confirmation or running, which leaves the buttons off. */
    busy: boolean;
    onbody: (text: string) => void;
    onsubmit: (event: ReviewEvent) => void;
  }

  let { body, comments, busy, onbody, onsubmit }: Props = $props();

  const EVENTS: ReviewEvent[] = ["APPROVE", "COMMENT", "REQUEST_CHANGES"];
  /** How many of the comments are listed by place before the rest are counted. */
  const LISTED = 5;

  const listed = $derived(comments.slice(0, LISTED));
  const hidden = $derived(Math.max(0, comments.length - LISTED));

  /** The place of a local comment, which counts rows from zero, as people count lines. */
  function placeOf(comment: ReviewDraftComment): string {
    return commentPlace({ path: comment.path, startLine: comment.startRow + 1, line: comment.endRow + 1 });
  }

  /** The heading over the comments: how many go with the review, or how to add some. */
  function headingOf(count: number): string {
    if (count === 0) {
      return "No comments on lines yet. Add them from the gutter of a file's changes.";
    }
    if (count === 1) {
      return "1 comment on a line goes with the review";
    }
    return `${count} comments on lines go with the review`;
  }
</script>

<View style={{ gap: 8 }}>
  <Text style={{ fontSize: fontSize.xxs, color: colors.dim, uppercase: true }}>Your review</Text>
  <View style={{ gap: 8, padding: 12, radius: radius.md, borderWidth: 1, borderColor: colors.line, background: colors.input }}>
    <Text style={{ fontSize: fontSize.xs, color: colors.muted }}>{headingOf(comments.length)}</Text>
    {#each listed as comment (comment.id)}
      <View style={{ direction: "row", gap: 8 }}>
        <Text style={{ shrink: 0, fontFamily: "mono", fontSize: fontSize.xs, color: colors.muted }}>{placeOf(comment)}</Text>
        <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.xs, color: colors.text }}>{commentPreview(comment.text, 80)}</Text>
      </View>
    {/each}
    {#if hidden > 0}
      <Text style={{ fontSize: fontSize.xs, color: colors.dim }}>and {hidden} more</Text>
    {/if}
    <Input
      value={body}
      multiline
      rows={3}
      placeholder="Say what you think of the pull request as a whole"
      oninput={onbody}
      style={{ fontSize: fontSize.sm, color: colors.text }}
    />
    <View style={{ direction: "row", align: "center", gap: 8, wrap: true }}>
      {#each EVENTS as event (event)}
        <Button
          style={{ height: 26, paddingX: 10, align: "center", radius: radius.sm, fontSize: fontSize.xs, fontWeight: "bold", background: colors.accent, color: colors.inverse }}
          disabledStyle={{ background: colors.elevated, color: colors.dim }}
          disabled={busy}
          onpress={() => onsubmit(event)}
        >
          <Text>{reviewEventWord(event, "Comment")}</Text>
        </Button>
      {/each}
    </View>
  </View>
</View>
