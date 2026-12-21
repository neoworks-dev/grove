<!--
  A session's chat in a pane: the session tabs along the top, the conversation over its composer
  and the agents list, with the plan and todos in a column at the right when the pane is
  wide enough. The edits button shows the column in a narrow pane, where it takes the place of the
  conversation, and hides it in a wide one. Pressing an agent in the list shows that agent's own
  chat in place of the conversation.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { View } from "@neoworks/svelte-gpui/ui";
  import type { Layout } from "@neoworks/svelte-gpui/ui";
  import type { FileIconSource } from "../explorer/fileIcons";
  import { paneZoom } from "../layout/paneZoom";
  import AgentChatView from "./AgentChatView.svelte";
  import AgentsList from "./AgentsList.svelte";
  import BackgroundCommands from "./BackgroundCommands.svelte";
  import { createBackgroundIo } from "./backgroundIo";
  import type { ChatSession } from "./chatSession";
  import Chat from "./chat/Chat.svelte";
  import Composer from "./Composer.svelte";
  import SecretPrompt from "./SecretPrompt.svelte";
  import SessionTabs from "./SessionTabs.svelte";
  import { modelLabel, type AgentRow } from "./subagents";
  import SidePanel from "./SidePanel.svelte";
  import type { AgentsService } from "./service";

  interface Props {
    agents: AgentsService;
    icons: FileIconSource;
    chat: ChatSession;
    /** The pane this is drawn in. */
    leafId: string;
    /** The pane this is drawn in has the focus. */
    focused: boolean;
    /** The pane is asked to show the overview of every session, from the tabs or the composer. */
    onoverview: () => void;
  }

  let { agents, icons, chat, leafId, focused, onoverview }: Props = $props();

  /** The pane is only worth a column for the plan and todos from this width on. */
  const MIN_WIDTH_FOR_SIDE_PANEL = 760;

  let width = $state(0);
  const zoom = paneZoom();
  let composer: ReturnType<typeof Composer> | undefined = $state();
  let agentsList: ReturnType<typeof AgentsList> | undefined = $state();
  /** What the user chose for the plan and files column; undefined while the pane's width decides. */
  let panelChoice = $state<boolean | undefined>(undefined);
  /** The agent whose own chat is shown, and that chat. */
  let viewedAgent = $state.raw<AgentRow | null>(null);
  let agentChat = $state.raw<ChatSession | null>(null);

  const running = $derived(chat.running());
  const plans = $derived(chat.plans());
  const wide = $derived(width >= MIN_WIDTH_FOR_SIDE_PANEL);
  const secretRequest = $derived(agents.secretRequestFor(chat.sessionId));
  const todos = $derived(chat.todos());
  const hasPanelContent = $derived(plans.length > 0 || todos.length > 0);
  const sidePanelShown = $derived.by(() => {
    if (!hasPanelContent) {
      return false;
    }
    if (panelChoice === undefined) {
      return wide;
    }
    return panelChoice;
  });
  /** A narrow pane gives the whole pane to the column, since beside the chat it would leave the chat no room. */
  const panelReplacesChat = $derived(sidePanelShown && !wide);
  const tabs = $derived(agents.siblingSessions(chat.sessionId));

  // The output files of background commands are read while the pane shows the session.
  $effect(() => {
    chat.followBackground(createBackgroundIo());
  });

  // The chat of the agent that was pressed follows its view until the user goes back.
  $effect(() => {
    const row = viewedAgent;
    if (row === null) {
      return;
    }
    const opened = untrack(() => agents.openAgentChat(chat.sessionId, row.harness));
    agentChat = opened;
    return () => {
      opened?.stop();
      agentChat = null;
    };
  });

  /** An agent's row was pressed: its own chat, or its session when it works in a directory of its own. */
  function openAgent(row: AgentRow): void {
    if (row.child !== undefined) {
      agents.openSession(row.child);
      return;
    }
    viewedAgent = row;
  }

  /** The model as it is shown in the agent's header. */
  function shownModel(row: AgentRow): string | undefined {
    if (row.model === undefined) {
      return undefined;
    }
    return modelLabel(row.model);
  }

  // The pane's keys reach this view through the service.
  $effect(() =>
    agents.registerPane(leafId, {
      togglePanel,
      focusAgents: () => agentsList?.focus() === true,
    }),
  );

  /** The edits button: shows the plan and files, or hides them. */
  function togglePanel(): void {
    panelChoice = !sidePanelShown;
  }

  /** Notes the pane's width, in its own units: a zoomed pane's layout is reported in window pixels. */
  function measured(box: Layout): void {
    width = box.width / zoom.zoom;
  }
</script>

<View style={{ flex: 1, minHeight: 0 }}>
  <SessionTabs
    sessions={tabs}
    current={chat.sessionId}
    onselect={(sessionId) => agents.showSession(leafId, sessionId)}
    onclose={(sessionId) => agents.closeTab(leafId, sessionId)}
    onnew={() => void agents.newSession()}
    edits={todos.length}
    panelShown={sidePanelShown}
    onpanel={togglePanel}
    {onoverview}
  />
  <View style={{ flex: 1, minHeight: 0, direction: "row" }} onlayout={measured}>
    {#if !panelReplacesChat}
      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        {#if viewedAgent !== null && agentChat !== null}
          <AgentChatView
            chat={agentChat}
            harness={viewedAgent.harness}
            model={shownModel(viewedAgent)}
            task={viewedAgent.task}
            onback={() => (viewedAgent = null)}
          />
        {:else}
          <Chat session={chat} {icons} />
          {#if secretRequest !== undefined}
            <SecretPrompt request={secretRequest} onanswer={(value) => agents.answerSecret(secretRequest.id, value)} />
          {/if}
          <Composer bind:this={composer} session={chat} {running} focused={focused && secretRequest === undefined} {onoverview} />
          <BackgroundCommands {chat} />
        {/if}
        <AgentsList bind:this={agentsList} {chat} sessions={agents.sessions()} onopen={openAgent} onleave={() => composer?.focus()} />
      </View>
    {/if}
    {#if sidePanelShown}
      <SidePanel {chat} fill={panelReplacesChat} />
    {/if}
  </View>
</View>
