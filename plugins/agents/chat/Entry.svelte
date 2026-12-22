<script lang="ts">
  // One row of work: an icon, a muted label, and at its end what it has to say (an exit code, a
  // status), its time while the pointer is over it, and a chevron if it has more to show. Pressed,
  // it opens its detail under it (Detail.svelte). A question to answer is always open, and a stub
  // while the composer answers it. A thought is no row: its text is drawn like the reply's.
  // Ported from neo-gui (neoworks-harness apps/gui, transcript/Entry.svelte).
  import { Icon, Text, View } from "@neoworks/svelte-gpui/ui";
  import caretDown from "@phosphor-icons/core/regular/caret-down.svg";
  import caretRight from "@phosphor-icons/core/regular/caret-right.svg";
  import warning from "@phosphor-icons/core/regular/warning-circle.svg";
  import { palette } from "../palette";
  import Component from "./Component.svelte";
  import { hasButtons, hasDoc, imagesOf } from "./components";
  import { useChat } from "./context";
  import Detail from "./Detail.svelte";
  import { clockTime } from "./format";
  import { iconOf } from "./icons";
  import { GUTTER, proseColor } from "./layout";
  import Spinner from "./Spinner.svelte";
  import { chatView } from "./viewState";
  import type { WorkEntry } from "./work";

  interface Props {
    entry: WorkEntry;
    /** Inside a group: no room above and below the row. */
    grouped?: boolean;
  }

  let { entry, grouped = false }: Props = $props();

  const p = palette;
  const chat = useChat();

  const asks = $derived(entry.kind === "question" && hasButtons(entry.item.component));
  const key = $derived(`${chat.sessionId}/${entry.id}`);
  /** Always open: a question to answer, a UI to use. */
  const pinned = $derived(asks || hasDoc(entry.item.component));
  const open = $derived(pinned || chatView.expanded || startsOpen() !== chatView.isOpened(key));
  const stub = $derived(asks && chat.isAnswering(entry.id) && !chatView.expanded);
  let hover = $state(false);

  /** A question that waits for its answer is not work in progress. */
  const spins = $derived(entry.live && entry.kind !== "question");
  const tint = $derived(tintOf(entry));
  const exit = $derived(failedExit(entry));

  /**
   * Whether the row is open until pressed: an edit with something to show (what was written stays
   * in sight), or a read that brought a picture back. A command's output only shows when opened.
   */
  function startsOpen(): boolean {
    if (entry.kind === "edit") {
      return (entry.files ?? []).some((file) => file.diff !== undefined);
    }
    return entry.kind === "read" && imagesOf(entry.item.component).length > 0;
  }

  /** The colour of the row's icon: red when it failed, green for the plan, else the text's. */
  function tintOf(work: WorkEntry): string | undefined {
    if (work.failed) {
      return p.danger;
    }
    if (work.kind === "plan") {
      return p.success;
    }
    return undefined;
  }

  /** What a failed command exited with; one that exited 0, or whose status is unknown, says nothing. */
  function failedExit(work: WorkEntry): number | undefined {
    if (work.kind !== "command" || work.exit === undefined || work.exit === 0) {
      return undefined;
    }
    return work.exit;
  }

  /** Opens or closes the row's detail. */
  function toggle(): void {
    chatView.toggleOpened(key);
  }
</script>

{#if entry.kind === "thought"}
  <!-- A thought: the text itself, in the flow of the turn, drawn as the reply's prose is. -->
  <View style={{ paddingX: 4, paddingY: grouped ? 2 : 6, color: proseColor(p), fontSize: p.text.body }}>
    <Component component={entry.item.component} ref={entry.item.ref} />
  </View>
{:else}
  <View>
    <View
      onpress={pinned ? undefined : toggle}
      onhover={(over: boolean) => (hover = over)}
      hover={pinned ? undefined : { background: p.hover, color: p.fg }}
      style={{
        direction: "row",
        align: "center",
        gap: 6,
        minHeight: 24,
        paddingX: 2,
        paddingY: grouped ? 0 : 2,
        radius: p.radius.s,
        fontSize: p.text.body,
        color: asks ? p.fg : p.muted,
        cursor: pinned ? undefined : "pointer",
      }}
    >
      <View style={{ width: GUTTER, height: 24, align: "center", justify: "center", color: tint, opacity: spins || tint ? 1 : 0.7 }}>
        {#if spins}
          <Spinner />
        {:else if entry.failed && entry.kind !== "command"}
          <Icon svg={warning} size={16} />
        {:else}
          <Icon svg={iconOf(entry.kind)} size={16} />
        {/if}
      </View>
      {#if stub}
        <Text style={{ flex: 1, minWidth: 0, truncate: true }}><Text style={{ color: p.fg, fontWeight: "medium" }}>{entry.label}</Text>{" · answer below"}</Text>
      {:else}
        <Text style={{ flex: 1, minWidth: 0, truncate: true, fontWeight: asks ? "medium" : "normal" }}>{entry.label}</Text>
      {/if}
      {#if exit !== undefined}
        <Text style={{ color: p.danger, fontSize: 12, fontFamily: "mono" }}>exit {exit}</Text>
      {:else if entry.status !== undefined}
        <Text style={{ fontSize: 12 }}>{entry.status}</Text>
      {/if}
      {#if entry.at !== undefined}
        <Text style={{ fontSize: 12, opacity: hover ? 1 : 0 }}>{clockTime(entry.at)}</Text>
      {/if}
      {#if !pinned}
        <Icon svg={open ? caretDown : caretRight} size={12} />
      {/if}
    </View>
    {#if open && !stub}
      <Detail {entry} />
    {/if}
  </View>
{/if}
