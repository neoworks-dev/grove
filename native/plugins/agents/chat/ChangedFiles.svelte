<script lang="ts">
  // The files a turn changed, on a card under its last reply: how many and how much, then a row
  // per file (its icon, its path with the directory muted in front of the name, and its changes) that shows how
  // it changed in a diff tab. Ported from neo-gui (neoworks-harness apps/gui,
  // transcript/ChangedFiles.svelte).
  import { Text, View } from "@neoworks/svelte-gpui/ui";
  import FileIconView from "../../explorer/FileIconView.svelte";
  import { iconForFile } from "../../explorer/fileIcons";
  import { palette } from "../palette";
  import { useChat, useIcons } from "./context";
  import { count } from "./format";
  import { proseColor, softBorder } from "./layout";
  import type { FileChange } from "./work";

  let { files }: { files: readonly FileChange[] } = $props();

  const p = palette;
  const chat = useChat();
  const icons = useIcons();

  const added = $derived(files.reduce((sum, file) => sum + file.added, 0));
  const removed = $derived(files.reduce((sum, file) => sum + file.removed, 0));
  const mono = { fontFamily: "mono" as const, fontSize: 12 };

  /** A path as its directory (with the slash) and its name. */
  function parts(path: string): { directory: string; name: string } {
    const slash = path.lastIndexOf("/");
    return { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) };
  }

  /** Shows how a file changed; its path is relative to the session's directory. */
  function openFile(path: string): void {
    const directory = chat.directory();
    if (path.startsWith("/") || directory === "") {
      chat.openDiff(path);
      return;
    }
    chat.openDiff(`${directory.replace(/\/+$/, "")}/${path}`);
  }
</script>

<View style={{ marginTop: 12, radius: p.radius.m, background: p.surface, borderWidth: 1, borderColor: softBorder(p), overflow: "hidden" }}>
  <View style={{ direction: "row", align: "center", gap: 8, paddingX: 12, paddingY: 6, minHeight: 32 }}>
    <Text style={{ fontSize: 12, fontWeight: "medium", color: p.fg }}>{count(files.length, "changed file")}</Text>
    <Text style={mono}><Text style={{ color: p.success }}>+{added}</Text>{" "}<Text style={{ color: p.danger }}>−{removed}</Text></Text>
  </View>
  <View style={{ padding: 6, paddingTop: 0 }}>
    {#each files as file (file.path)}
      {@const where = parts(file.path)}
      <View
        onpress={() => openFile(file.path)}
        hover={{ background: p.hover }}
        style={{ direction: "row", align: "center", gap: 8, paddingX: 6, paddingY: 4, radius: p.radius.s, cursor: "pointer" }}
      >
        {#if icons !== undefined}
          <FileIconView icon={iconForFile(icons.iconSet(), where.name)} size={14} fallbackColor={p.muted} />
        {/if}
        <Text style={{ ...mono, flex: 1, minWidth: 0, truncate: true, color: proseColor(p) }}><Text style={{ color: p.muted }}>{where.directory}</Text>{where.name}</Text>
        <Text style={{ ...mono, fontSize: 11 }}><Text style={{ color: p.success }}>+{file.added}</Text>{" "}<Text style={{ color: p.danger }}>−{file.removed}</Text></Text>
      </View>
    {/each}
  </View>
</View>
