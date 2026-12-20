<script lang="ts">
  // "Worked for 3m 43s ⌄": the header of a finished turn's work. The work shows under it until it
  // is pressed, and hides until pressed again; what was closed is kept for the turn while the app
  // runs. Ported from neo-gui (neoworks-harness apps/gui, transcript/FoldRow.svelte).
  import { Icon, Text, View } from "@neoworks/svelte-gpui/ui";
  import caretDown from "@phosphor-icons/core/regular/caret-down.svg";
  import caretRight from "@phosphor-icons/core/regular/caret-right.svg";
  import { palette } from "../palette";
  import { useChat } from "./context";
  import ItemFrame from "./ItemFrame.svelte";
  import { softBorder } from "./layout";
  import { chatView } from "./viewState";

  let { foldKey, open, label }: { foldKey: string; open: boolean; label: string } = $props();

  const p = palette;
  const chat = useChat();
</script>

<ItemFrame gap={12}>
  <View
    onpress={() => chatView.toggleOpened(`${chat.sessionId}/${foldKey}`)}
    hover={{ color: p.fg }}
    style={{
      direction: "row",
      align: "center",
      gap: 4,
      paddingX: 4,
      paddingBottom: 8,
      borderBottomWidth: 1,
      borderColor: softBorder(p),
      fontSize: p.text.body,
      color: p.muted,
      cursor: "pointer",
    }}
  >
    <Text>{label}</Text>
    <Icon svg={open ? caretDown : caretRight} size={14} />
  </View>
</ItemFrame>
