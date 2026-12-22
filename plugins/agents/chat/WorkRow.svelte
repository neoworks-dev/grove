<script lang="ts">
  // The row of a group of work: one entry draws as itself; several under a header that says what
  // they did, which opens to the entries in a box that scrolls past a cap (a List is not nested in
  // a List; a Scroll with a height limit is). While the group runs the header says what the
  // latest of them is doing. Ported from neo-gui (neoworks-harness apps/gui, transcript/Work.svelte).
  import { Icon, Scroll, Text, View } from "@neoworks/svelte-gpui/ui";
  import caretDown from "@phosphor-icons/core/regular/caret-down.svg";
  import caretRight from "@phosphor-icons/core/regular/caret-right.svg";
  import { palette } from "../palette";
  import { useChat } from "./context";
  import Entry from "./Entry.svelte";
  import { iconOf } from "./icons";
  import ItemFrame from "./ItemFrame.svelte";
  import { GUTTER, softBorder } from "./layout";
  import { chatView } from "./viewState";
  import { groupLabel, leadKind, type WorkEntry } from "./work";

  interface Props {
    key: string;
    entries: WorkEntry[];
    live: boolean;
  }

  let { key, entries, live }: Props = $props();

  const p = palette;
  const chat = useChat();

  /** The most a group's box shows before it scrolls. */
  const MAX_HEIGHT = 288;

  const only = $derived(onlyEntry(entries));
  const openKey = $derived(`${chat.sessionId}/group:${key}`);
  const open = $derived(chatView.expanded || chatView.isOpened(openKey));
  const failed = $derived(entries.some((entry) => entry.failed));
  const gap = $derived(groupGap(only));

  /** The group's one entry, or undefined when it has several. */
  function onlyEntry(all: readonly WorkEntry[]): WorkEntry | undefined {
    if (all.length !== 1) {
      return undefined;
    }
    return all[0];
  }

  /** The room under the row: more under a question, which ends what came before it. */
  function groupGap(entry: WorkEntry | undefined): number {
    if (entry !== undefined && entry.kind === "question") {
      return 16;
    }
    return 6;
  }
</script>

<ItemFrame {gap}>
  {#if only}
    <Entry entry={only} />
  {:else}
    <View
      onpress={() => chatView.toggleOpened(openKey)}
      hover={{ background: p.hover, color: p.fg }}
      style={{ direction: "row", align: "center", gap: 6, minHeight: 24, paddingX: 2, paddingY: 2, radius: p.radius.s, fontSize: p.text.body, color: p.muted, cursor: "pointer" }}
    >
      <View style={{ width: GUTTER, height: 24, align: "center", justify: "center", color: failed ? p.danger : undefined, opacity: live || failed ? 1 : 0.7 }}>
        <Icon svg={iconOf(leadKind(entries))} size={16} />
      </View>
      <Text style={{ flex: 1, minWidth: 0, truncate: true }}>{groupLabel(entries, live)}</Text>
      <Icon svg={open ? caretDown : caretRight} size={12} />
    </View>
    {#if open}
      <View style={{ marginLeft: 12, marginTop: 2, borderLeftWidth: 1, borderColor: softBorder(p) }}>
        <Scroll style={{ maxHeight: MAX_HEIGHT }}>
          <View style={{ paddingLeft: 8 }}>
            {#each entries as entry (entry.id)}
              <Entry {entry} grouped />
            {/each}
          </View>
        </Scroll>
      </View>
    {/if}
  {/if}
</ItemFrame>
