<!--
  The focused file's unsaved-changes marker and the editor's message, as a status bar entry. The
  file's path is the breadcrumbs' entry beside it.
-->
<script lang="ts">
  import { Text } from "@neoworks/svelte-gpui/ui";
  import type { EditorService } from "./service";

  let { service }: { service: EditorService } = $props();

  const buffer = $derived(service.active());
  const message = $derived(service.message());

  /** A dot while the file has unsaved changes, and any message after that. */
  const description = $derived.by(() => {
    let text = "";
    if (buffer && buffer.dirty) {
      text = "●";
    }
    if (message && text !== "") {
      return `${text} · ${message}`;
    }
    return text + message;
  });

  const color = $derived.by(() => {
    if (buffer && buffer.dirty) {
      return "#f97316";
    }
    return "#a1a1aa";
  });
</script>

<Text style={{ color, fontSize: 12, nowrap: true }}>{description}</Text>
