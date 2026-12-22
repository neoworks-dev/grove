<!--
  The column at the right of an agent pane, shown while there is a plan or a todo to show and the
  pane is wide enough. The files the session touched are marked in the explorer instead.
-->
<script lang="ts">
  import { View } from "@neoworks/svelte-gpui/ui";
  import type { ChatSession } from "./chatSession";
  import { palette } from "./palette";
  import Plan from "./Plan.svelte";
  import Todos from "./Todos.svelte";

  interface Props {
    chat: ChatSession;
    /** The column takes all the room it has, instead of its own width. */
    fill?: boolean;
  }

  let { chat, fill = false }: Props = $props();

  const p = palette;
</script>

<View
  style={{
    width: fill ? undefined : 380,
    flex: fill ? 1 : undefined,
    shrink: 0,
    gap: p.space.l,
    padding: p.space.m,
    background: p.bg,
    borderLeftWidth: fill ? 0 : 1,
    borderColor: p.border,
  }}
>
  <Todos {chat} />
  <Plan plans={chat.plans()} />
</View>
