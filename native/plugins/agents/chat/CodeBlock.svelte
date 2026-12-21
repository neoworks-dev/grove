<script lang="ts">
  // Code or command output: mono on the surface colour, long lines scroll sideways, in the colours
  // of the fence's language when the host's highlighter knows it. Capped, since one text of many
  // thousand lines makes every frame slow.
  import { Scroll, Text, View } from "@neoworks/svelte-gpui/ui";
  import { activeEditorTheme } from "../../theme/editorTheme";
  import { pathOfFence, type Run } from "../highlight";
  import { chatHighlighter } from "../highlightHost";
  import CodeText from "./CodeText.svelte";
  import { lineHeightOf } from "./components";
  import { clip } from "./diff";
  import { palette } from "../palette";

  interface Props {
    code: string;
    /** The fence's language, such as `ts` or `typescript`; drawn plain without one. */
    language?: string;
    /** Lines to show before "… N more lines"; all (up to a cap) when absent. */
    limit?: number;
  }

  /** The most lines drawn, however much the result holds. */
  const CAP = 400;

  let { code, language, limit }: Props = $props();
  const p = palette;

  const lines = $derived(code.replace(/\n+$/, "").split("\n"));
  const clipped = $derived(clip(lines, limit ?? CAP));
  const text = $derived(clipped.shown.join("\n"));
  const style = $derived({ fontFamily: "mono", fontSize: p.text.code, lineHeight: lineHeightOf(p.text.code), nowrap: true });

  /** Each shown line's runs in the language's colours; none until the host answers, or when it knows no such language. */
  let highlighted = $state.raw<Run[][] | undefined>();
  $effect(() => {
    const path = pathOfFence(language);
    const shown = text;
    highlighted = undefined;
    if (path === null) {
      return;
    }
    const syntax = activeEditorTheme().syntax;
    let current = true;
    void chatHighlighter.lines(shown, path, syntax).then((runs) => {
      if (current) {
        highlighted = runs;
      }
    });
    return () => {
      current = false;
    };
  });

  /** A line's runs; an empty line is one space, so it keeps its height. */
  function runsOf(line: string, runs: Run[] | undefined): Run[] | undefined {
    if (line === "") {
      return [{ text: " " }];
    }
    return runs;
  }
</script>

<View style={{ background: p.surface, radius: 6 }}>
  <Scroll horizontal>
    <View style={{ padding: [p.space.m, p.space.l] }}>
      {#if highlighted === undefined}
        <Text pre {style}>{text}</Text>
      {:else}
        {#each clipped.shown as line, index}
          <CodeText text={line} runs={runsOf(line, highlighted[index])} {style} />
        {/each}
      {/if}
    </View>
  </Scroll>
  {#if clipped.hidden > 0}
    <View style={{ paddingX: p.space.l, paddingBottom: p.space.m }}>
      <Text style={{ color: p.muted }}>… {clipped.hidden} more lines</Text>
    </View>
  {/if}
</View>
