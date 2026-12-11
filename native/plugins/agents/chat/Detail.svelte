<script lang="ts">
  // What a work row shows when it is open, by the kind of work: the command and what it printed,
  // the paths read, each file changed with a button for its diff, the plan's lines, the arguments
  // of a tool, a thought as written. Output is mono and muted in a box that scrolls past its cap.
  // Ported from neo-gui (neoworks-harness apps/gui, transcript/Detail.svelte).
  import { Button, Scroll, Text, View } from "@neoworks/svelte-gpui/ui";
  import { palette } from "../palette";
  import Component from "./Component.svelte";
  import { hasButtons, hasDoc, imagesOf } from "./components";
  import { useChat } from "./context";
  import DiffView from "./DiffView.svelte";
  import { tailLines } from "./format";
  import { DETAIL_INDENT, EDIT_LINES, PREVIEW_LINES, proseColor } from "./layout";
  import { chatView } from "./viewState";
  import type { PlanLine, WorkEntry } from "./work";

  let { entry }: { entry: WorkEntry } = $props();

  const p = palette;
  const chat = useChat();

  /** The most lines of output drawn; the end of it, which is where the failure is. */
  const OUTPUT_LINES = 400;
  const mono = { fontFamily: "mono" as const, fontSize: 12 };

  const output = $derived(tailLines(entry.output ?? "", OUTPUT_LINES));

  /** A path the work row shows relative to the session's directory, made absolute again. */
  function absolutePath(path: string): string {
    const directory = chat.directory();
    if (path.startsWith("/") || directory === "") {
      return path;
    }
    return `${directory.replace(/\/+$/, "")}/${path}`;
  }

  /** The mark in front of a plan line: done, in progress or still to do. */
  function planMark(line: PlanLine): string {
    if (line.done) {
      return "✓";
    }
    if (line.active) {
      return "◐";
    }
    return "○";
  }

  /** Lines a diff shows before "… N more lines"; all once results are shown in full. */
  function diffLimit(): number | undefined {
    if (chatView.expanded) {
      return undefined;
    }
    return EDIT_LINES;
  }

  /** Lines a question's preview shows before its buttons; all once results are shown in full. */
  function questionLimit(): number | undefined {
    if (!hasButtons(entry.item.component) || chatView.expanded) {
      return undefined;
    }
    return PREVIEW_LINES;
  }
</script>

{#snippet block(text: string, cap: number, tone: string, hidden: number)}
  <View style={{ background: p.surface, radius: p.radius.s }}>
    <Scroll style={{ maxHeight: cap }}>
      <View style={{ paddingX: 10, paddingY: 6 }}>
        {#if hidden > 0}
          <Text style={{ ...mono, color: p.muted }}>… {hidden} earlier lines</Text>
        {/if}
        <Text pre style={{ ...mono, lineHeight: 17, color: tone }}>{text}</Text>
      </View>
    </Scroll>
  </View>
{/snippet}

<View style={{ paddingLeft: DETAIL_INDENT, paddingY: 4, gap: 6 }}>
  {#if entry.kind === "command"}
    <Text pre style={{ ...mono, lineHeight: 17, color: p.fg }}><Text style={{ color: p.muted }}>{"$ "}</Text>{entry.command ?? ""}</Text>
    {#if output.text.trim() !== ""}
      {@render block(output.text, 320, p.muted, output.hidden)}
    {:else}
      <Text style={{ italic: true, color: p.muted }}>No output.</Text>
    {/if}
  {:else if entry.kind === "read"}
    {#each entry.paths ?? [] as path}
      <Text style={{ ...mono, color: proseColor(p), truncate: true }}>{path}</Text>
    {/each}
    <!-- A picture the agent read: the picture itself. -->
    {#each imagesOf(entry.item.component) as image}
      <Component component={image} ref={entry.item.ref} />
    {/each}
  {:else if entry.kind === "edit"}
    <!-- What was written: each file's line and its diff. -->
    {#each entry.files ?? [] as file}
      <View style={{ direction: "row", align: "center", gap: 8 }}>
        <Text style={{ ...mono, flex: 1, minWidth: 0, truncate: true, color: p.muted }}>{file.path}</Text>
        {#if file.diff}
          <Text style={mono}><Text style={{ color: p.success }}>+{file.added}</Text>{" "}<Text style={{ color: p.danger }}>−{file.removed}</Text></Text>
          <Button
            onpress={() => chat.openDiff(absolutePath(file.path))}
            style={{ paddingX: 8, paddingY: 2, radius: 6, borderWidth: 1, borderColor: p.border, fontSize: 12, color: p.fg }}
            hover={{ background: p.hover }}
          >
            <Text>Open diff</Text>
          </Button>
        {/if}
      </View>
      {#if file.diff}
        <DiffView diff={file.diff} limit={diffLimit()} />
      {/if}
    {/each}
  {:else if entry.kind === "plan"}
    {#each entry.plan ?? [] as line}
      <Text style={{ ...mono, color: line.active ? p.fg : p.muted }}>{planMark(line)} {line.text}</Text>
    {/each}
  {:else if entry.kind === "thought"}
    <View style={{ color: p.muted }}>
      <Component component={entry.item.component} ref={entry.item.ref} />
    </View>
  {:else if entry.kind === "question" || hasDoc(entry.item.component)}
    <Component component={entry.item.component} ref={entry.item.ref} limit={questionLimit()} />
  {:else}
    {#if entry.input}
      <Text style={{ fontSize: 11, color: p.muted }}>Tool input</Text>
      {@render block(entry.input, 256, proseColor(p), 0)}
    {/if}
    {#if output.text.trim() !== ""}
      {@render block(output.text, 256, p.muted, output.hidden)}
    {:else if !entry.input}
      <Text style={{ italic: true, color: p.muted }}>No output.</Text>
    {/if}
  {/if}
</View>
