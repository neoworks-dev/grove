<script lang="ts">
  // A shell command as the terminal app shows one: after a muted `$`, broken after its `&&`, `||`
  // and `;` (and `|` when need be) once it is long, the parts after the first indented, and
  // coloured by the host's shell grammar once it answers. Ported from neo-gui (neoworks-harness
  // apps/gui, widgets/Command.svelte).
  import { Text } from "@neoworks/svelte-gpui/ui";
  import { activeEditorTheme } from "../../theme/editorTheme";
  import type { Run } from "../highlight";
  import { chatHighlighter } from "../highlightHost";
  import { palette } from "../palette";
  import CodeText from "./CodeText.svelte";
  import { reflowCommand } from "./commandFlow";

  interface Props {
    command: string;
    /** Characters a line may take before it breaks after its operators. */
    width?: number;
  }

  let { command, width = 72 }: Props = $props();

  const p = palette;
  /** The name the host's highlighter tells the shell grammar by. */
  const SHELL_PATH = "command.sh";

  const flowed = $derived(reflowCommand(command.trim(), width));
  const lines = $derived(flowed.split("\n"));

  /** Each line's runs in the shell's colours; none until the host answers, or when it knows no shell. */
  let highlighted = $state.raw<Run[][] | undefined>();
  $effect(() => {
    const text = flowed;
    const syntax = activeEditorTheme().syntax;
    let current = true;
    void chatHighlighter.lines(text, SHELL_PATH, syntax).then((runs) => {
      if (current) {
        highlighted = runs;
      }
    });
    return () => {
      current = false;
    };
  });

  /** The runs of line `index`, or undefined to draw it plain. */
  function runsOf(index: number): Run[] | undefined {
    if (highlighted === undefined) {
      return undefined;
    }
    return highlighted[index];
  }

  /** What comes in front of a line: the `$` on the first, the indent on the rest. */
  function lead(index: number): string {
    if (index === 0) {
      return "$ ";
    }
    return "  ";
  }
</script>

{#each lines as line, index}
  <Text pre style={{ fontFamily: "mono", fontSize: 12, lineHeight: 17, color: p.fg }}
    ><Text style={{ color: p.muted }}>{lead(index)}</Text><CodeText text={line} runs={runsOf(index)} /></Text
  >
{/each}
