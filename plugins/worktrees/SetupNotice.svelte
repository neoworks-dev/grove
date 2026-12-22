<!--
  Where a new worktree's setup is: the question whether the repository's commands may run, which one
  runs now, or which failed and with what. The commands are shown whole, since saying yes runs them.
-->
<script lang="ts">
  import { Button, Scroll, Text, View } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize, radius } from "../theme/tokens";
  import type { SetupState, WorktreeSetup } from "./setup";

  interface Props {
    setup: WorktreeSetup;
    progress: SetupState;
  }

  let { setup, progress }: Props = $props();
</script>

{#snippet commandText(text: string)}
  <Text style={{ fontFamily: "mono", fontSize: fontSize.xxs, color: colors.text }}>{text}</Text>
{/snippet}

<View style={{ gap: 6, paddingX: 12, paddingBottom: 8, shrink: 0 }}>
  {#if progress.step === "asking"}
    <Text style={{ fontSize: fontSize.xs, color: colors.text }}>Run the setup commands for {progress.worktree.name}?</Text>
    <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>
      This repository's grove.config.yaml runs these in new worktrees. Grove asks again when they change.
    </Text>
    <Scroll style={{ maxHeight: 220, radius: radius.sm, background: colors.input }}>
      <View style={{ padding: 8, gap: 4 }}>
        {#each progress.commands as text}
          {@render commandText(text)}
        {/each}
      </View>
    </Scroll>
    <View style={{ direction: "row", gap: 6 }}>
      <Button
        style={{ paddingX: 10, height: 24, radius: radius.sm, background: colors.elevated, color: colors.text, fontSize: fontSize.xs }}
        hover={{ background: colors.hover }}
        onpress={() => void setup.allow(progress.worktree)}
      >
        <Text>Trust and run</Text>
      </Button>
      <Button
        style={{ paddingX: 10, height: 24, radius: radius.sm, color: colors.muted, fontSize: fontSize.xs }}
        hover={{ background: colors.hover }}
        onpress={() => setup.dismiss(progress.worktree.id)}
      >
        <Text>Don't run</Text>
      </Button>
    </View>
  {:else if progress.step === "running"}
    <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>Setting up {progress.worktree.name}</Text>
    {@render commandText(progress.command)}
  {:else}
    <View style={{ direction: "row", gap: 6 }}>
      <Text style={{ flex: 1, minWidth: 0, fontSize: fontSize.xxs, color: colors.red }}>Setting up {progress.worktree.name} failed</Text>
      <Button style={{ color: colors.dim, fontSize: fontSize.xxs }} onpress={() => setup.dismiss(progress.worktree.id)}><Text>Dismiss</Text></Button>
    </View>
    <Scroll style={{ maxHeight: 220, radius: radius.sm, background: colors.input }}>
      <View style={{ padding: 8, gap: 4 }}>
        {#each progress.failures as failure}
          {@render commandText(failure.command)}
          <Text style={{ fontFamily: "mono", fontSize: fontSize.xxs, color: colors.dim }}>{failure.output}</Text>
        {/each}
      </View>
    </Scroll>
  {/if}
</View>
