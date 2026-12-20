<!--
  A picker row's title when it is a line of code: plain until the host has parsed it, then in the
  editor's syntax colours for the language the file's name says. The chat's highlighter does the
  parsing and keeps what it has answered, so a row scrolled back into view is coloured at once.
-->
<script lang="ts">
  import CodeText from "../agents/chat/CodeText.svelte";
  import type { Run } from "../agents/highlight";
  import { chatHighlighter } from "../agents/highlightHost";
  import { activeEditorTheme } from "../theme/editorTheme";

  interface Props {
    text: string;
    /** The file the line is from; its extension picks the language. */
    path: string;
    style?: Record<string, unknown>;
  }

  let { text, path, style }: Props = $props();

  /** The runs of the line in the syntax colours; none until the host answers, or when it knows no such language. */
  let runs = $state.raw<Run[] | undefined>();

  $effect(() => {
    const line = text;
    const file = path;
    const syntax = activeEditorTheme().syntax;
    let current = true;
    void chatHighlighter.lines(line, file, syntax).then((highlighted) => {
      if (current) {
        runs = highlighted?.[0];
      }
    });
    return () => {
      current = false;
      runs = undefined;
    };
  });
</script>

<CodeText {text} {runs} {style} />
