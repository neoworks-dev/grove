<script lang="ts">
  // The files a turn changed, as the daemon lists them when the turn ends, on a card: what it
  // says in all, then a row per file with its icon, its path (the directory muted in front of the
  // name), its line counts and a Revert, which puts the file back as it was before the turn.
  // Pressing a row shows how the file changed in a diff tab.
  import { Button, Text, View } from "@neoworks/svelte-gpui/ui";
  import FileIconView from "../../explorer/FileIconView.svelte";
  import { iconForFile } from "../../explorer/fileIcons";
  import { palette } from "../palette";
  import { useChat, useIcons } from "./context";
  import ItemFrame from "./ItemFrame.svelte";
  import { proseColor, softBorder } from "./layout";
  import type { TurnFile, TurnFiles } from "./turnFiles";

  let { itemRef, list }: { itemRef: string; list: TurnFiles } = $props();

  const p = palette;
  const chat = useChat();
  const icons = useIcons();
  const mono = { fontFamily: "mono" as const, fontSize: 12 };

  /** The daemon's label with a capital: `Changed 2 files +2 −0`. */
  const title = $derived(list.label.charAt(0).toUpperCase() + list.label.slice(1));

  /** A path as its directory (with the slash) and its name. */
  function parts(path: string): { directory: string; name: string } {
    const slash = path.lastIndexOf("/");
    return { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) };
  }

  /** Shows how a file changed; a path the daemon gave relative to the session's directory is made absolute. */
  function openFile(path: string): void {
    const directory = chat.directory();
    if (path.startsWith("/") || directory === "") {
      chat.openDiff(path);
      return;
    }
    chat.openDiff(`${directory.replace(/\/+$/, "")}/${path}`);
  }

  /** Asks the daemon to put the file back as it was before the turn. */
  function revert(file: TurnFile): void {
    if (file.revert === undefined) {
      return;
    }
    void chat.action(itemRef, file.revert.action, file.revert.args);
  }
</script>

<ItemFrame gap={12}>
  <View style={{ radius: p.radius.m, background: p.surface, borderWidth: 1, borderColor: softBorder(p), overflow: "hidden" }}>
    <View style={{ direction: "row", align: "center", paddingX: 12, paddingY: 6, minHeight: 32 }}>
      <Text style={{ fontSize: 12, fontWeight: "medium", color: p.fg }}>{title}</Text>
    </View>
    <View style={{ padding: 6, paddingTop: 0 }}>
      {#each list.files as file (file.path)}
        {@const where = parts(file.path)}
        <View
          onpress={() => openFile(file.fullPath)}
          hover={{ background: p.hover }}
          style={{ direction: "row", align: "center", gap: 8, paddingX: 6, paddingY: 3, radius: p.radius.s, cursor: "pointer" }}
        >
          {#if icons !== undefined}
            <FileIconView icon={iconForFile(icons.iconSet(), where.name)} size={14} fallbackColor={p.muted} />
          {/if}
          <Text style={{ ...mono, flex: 1, minWidth: 0, truncate: true, color: proseColor(p) }}><Text style={{ color: p.muted }}>{where.directory}</Text>{where.name}</Text>
          <Text style={{ ...mono, fontSize: 11, color: p.muted }}>{file.counts}</Text>
          {#if file.revert !== undefined}
            <Button
              onpress={() => revert(file)}
              style={{ paddingX: 8, paddingY: 2, radius: 6, fontSize: 12, color: p.muted }}
              hover={{ background: p.hover, color: p.fg }}
            >
              <Text>Revert</Text>
            </Button>
          {/if}
        </View>
      {/each}
    </View>
  </View>
</ItemFrame>
