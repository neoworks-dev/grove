<!--
  The agents view: the suite daemon's sessions for the open repository, grouped by worktree with the
  shown worktree first. Pressing a session opens its chat in a pane, and "New" starts a session in the
  shown worktree. The daemon is started the first time the view is drawn.
-->
<script lang="ts">
  import { Button, Icon, List, Text, View } from "@neoworks/svelte-gpui/ui";
  import plus from "@phosphor-icons/core/regular/plus.svg";
  import { colors, fontSize, radius } from "../theme/tokens";
  import type { WorkspaceService } from "../workspace/service";
  import SessionDetails from "./SessionDetails.svelte";
  import SessionRow from "./SessionRow.svelte";
  import { listEntries, type SessionEntry } from "./sessions";
  import type { AgentsService } from "./service";

  interface Props {
    agents: AgentsService;
    workspace: WorkspaceService;
  }

  let { agents, workspace }: Props = $props();

  const connection = $derived(agents.state());
  const repo = $derived(workspace.repo());
  const groups = $derived(agents.groups());
  const entries = $derived(listEntries(groups));
  const sessionCount = $derived(groups.reduce((count, group) => count + group.rows.length, 0));

  /** The time the ages are counted to; moves on while the view is drawn. */
  let now = $state(Date.now());

  // The daemon starts the first time the view is drawn, and the ages move on while it is.
  $effect(() => {
    void agents.ensureStarted();
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });
</script>

<View style={{ flex: 1, minHeight: 0 }}>
  {#if connection.connection === "unavailable"}
    <View style={{ padding: 12, gap: 8 }}>
      <Text style={{ fontSize: fontSize.xs, color: colors.text }}>Can't reach the suite daemon.</Text>
      {#if connection.message !== undefined}
        <Text style={{ fontSize: fontSize.xxs, color: colors.dim }}>{connection.message}</Text>
      {/if}
      <Button
        onpress={() => void agents.retry()}
        style={{ alignSelf: "start", paddingX: 10, height: 24, align: "center", radius: radius.sm, background: colors.hover, color: colors.text, fontSize: fontSize.xs }}
        hover={{ background: colors.raised }}
      >
        <Text>Try again</Text>
      </Button>
    </View>
  {:else if repo === null}
    <View style={{ padding: 12 }}>
      <Text style={{ fontSize: fontSize.xs, color: colors.dim }}>Open a folder to see its agent sessions.</Text>
    </View>
  {:else}
    <View style={{ direction: "row", align: "center", gap: 2, height: 28, shrink: 0, paddingLeft: 12, paddingRight: 6 }}>
      <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.xxs, color: colors.dim, uppercase: true }}>
        {#if connection.connection === "open"}{sessionCount} sessions{:else}Connecting…{/if}
      </Text>
      <Button
        style={{ height: 22, paddingX: 6, gap: 4, align: "center", radius: radius.sm, color: colors.dim, fontSize: fontSize.xxs }}
        hover={{ background: colors.hover, color: colors.text }}
        onpress={() => void agents.newSession()}
      >
        <Icon svg={plus} size={12} />
        <Text>New session</Text>
      </Button>
    </View>

    <List items={entries} key={(entry: SessionEntry) => entry.key} style={{ flex: 1, minHeight: 0 }}>
      {#snippet row(entry: SessionEntry)}
        {#if entry.kind === "group"}
          <View style={{ direction: "row", align: "center", gap: 6, paddingX: 12, paddingTop: 10, paddingBottom: 4 }}>
            <Text style={{ flex: 1, minWidth: 0, truncate: true, fontFamily: "mono", fontSize: fontSize.xxs, color: entry.group.selected ? colors.text : colors.dim }}>
              {entry.group.name}
            </Text>
          </View>
        {:else if entry.kind === "empty"}
          <Text style={{ paddingX: 12, paddingY: 4, fontSize: fontSize.xxs, color: colors.faint }}>No sessions here yet.</Text>
        {:else}
          <SessionRow
            row={entry.row}
            shown={agents.isShown(entry.row.info.id)}
            {now}
            onpress={() => agents.openSession(entry.row.info.id)}
          />
        {/if}
      {/snippet}
    </List>
    <SessionDetails {agents} />
  {/if}
</View>
