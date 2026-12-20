<!--
  What the shown worktree is being reviewed against, in the status bar: the pull request, the base
  branch and the commit the files are compared with, so a file with no edits of its own being
  listed has its reason. A refusal to start a review shows here as well, until it is pressed.
-->
<script lang="ts">
  import { Button, Text } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize, radius } from "../theme/tokens";
  import type { PullReviewService } from "./service";

  let { review }: { review: PullReviewService } = $props();

  const status = $derived(review.status());
  const notice = $derived(review.notice());
</script>

{#if notice !== ""}
  <Button style={{ paddingX: 4, radius: radius.sm, maxWidth: 640 }} hover={{ background: colors.hover }} onpress={() => review.clearNotice()}>
    <Text style={{ fontSize: fontSize.xs, color: colors.red, truncate: true, nowrap: true }}>{notice}</Text>
  </Button>
{:else if status !== ""}
  <Text style={{ fontSize: fontSize.xs, color: colors.muted, truncate: true, nowrap: true, maxWidth: 520 }}>{status}</Text>
{/if}
