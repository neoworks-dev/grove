<!--
  A Docker pane: containers grouped by Compose project, images, volumes and networks as lists, or
  one of them opened with its details and log. The pane takes the keyboard while it is focused and
  no box is typed in; the keys are in the service's `handleKey`.
-->
<script lang="ts">
  import { Button, Text, View, type KeyEvent } from "@neoworks/svelte-gpui/ui";
  import { untrack } from "svelte";
  import type { KeymapService } from "../../kernel/keymap/service";
  import { colors, fontSize, radius } from "../theme/tokens";
  import DetailHeader from "./DetailHeader.svelte";
  import EntryList from "./EntryList.svelte";
  import InspectPage from "./InspectPage.svelte";
  import LogPane from "./LogPane.svelte";
  import { toggleOf, type ContainerGroup, type ListEntry, type Port } from "./model";
  import type { ContainerAction, DockerService } from "./service";
  import Toolbar from "./Toolbar.svelte";
  import Unavailable from "./Unavailable.svelte";

  interface Props {
    docker: DockerService;
    keymap: KeymapService;
    layout: { readonly focusedLeafId: string };
    /** The pane this is drawn in. */
    leafId?: string;
  }

  let { docker, keymap, layout, leafId = "main" }: Props = $props();

  let root: ReturnType<typeof View> | undefined = $state();
  let width = $state(600);

  const view = $derived(docker.view(leafId));
  const entries = $derived(docker.entries(leafId));
  const focusRequest = $derived(docker.focusRequest(leafId));
  const logged = $derived(docker.logLines(leafId));
  const container = $derived.by(() => {
    if (view.detail === null || view.detail.kind !== "containers") {
      return null;
    }
    return docker.container(view.detail.id);
  });
  const narrow = $derived(width < 420);

  const emptyText = $derived.by(() => {
    if (view.loading) {
      return "Loading…";
    }
    if (view.filter !== "") {
      return "Nothing matches the filter.";
    }
    return `There are no ${view.tab}.`;
  });

  // Shown means attached: events and streams only run while a pane is.
  $effect(() => {
    const leaf = leafId;
    return untrack(() => docker.attach(leaf));
  });

  // The focused pane has the keyboard, and gets it back when a box lets go.
  $effect(() => {
    if (focusRequest === "list" && root !== undefined) {
      untrack(() => {
        root?.focus();
        docker.focusServed(leafId);
      });
    }
  });
  // A primitive, so the effect runs when the pane gains the focus and not on every layout change,
  // which would take the keyboard back from a box.
  const focused = $derived(layout.focusedLeafId === leafId);
  $effect(() => {
    if (focused && root !== undefined) {
      untrack(() => docker.requestFocus(leafId, "list"));
    }
  });

  /** Gives a key to the service unless a binding sequence or a modifier has it. */
  function key(event: KeyEvent): void {
    if (event.ctrl || event.alt || event.meta || keymap.isPending()) {
      return;
    }
    if (docker.handleKey(leafId, event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /** Back to the list's keys after a press or a box. */
  function takeKeyboard(): void {
    docker.requestFocus(leafId, "list");
  }

  /** Does what a press asked, and keeps the keys on the pane. */
  function act(run: () => unknown): void {
    takeKeyboard();
    void run();
  }
</script>

<View
  bind:this={root}
  focusable
  onkey={key}
  onresize={(size) => (width = size.width)}
  style={{ flex: 1, minHeight: 0, minWidth: 0, background: colors.surface }}
>
  {#if view.confirmation !== null}
    <View style={{ direction: "row", align: "center", wrap: true, gap: 8, shrink: 0, padding: 8, background: colors.redSoft }}>
      <Text style={{ flex: 1, minWidth: 160, fontSize: fontSize.xs, color: colors.text }}>{view.confirmation.message}</Text>
      {#if view.confirmation.action !== null}
        <Button
          style={{ height: 24, paddingX: 10, align: "center", radius: radius.sm, background: colors.red, color: colors.surface, fontSize: fontSize.xs }}
          onpress={() => act(() => docker.confirm(leafId))}
        >
          <Text>{view.confirmation.action} (y)</Text>
        </Button>
      {/if}
      <Button
        style={{ height: 24, paddingX: 10, align: "center", radius: radius.sm, background: colors.elevated, color: colors.text, fontSize: fontSize.xs }}
        onpress={() => act(() => docker.cancel(leafId))}
      >
        <Text>Cancel (Esc)</Text>
      </Button>
    </View>
  {/if}
  {#if view.notice !== ""}
    <View style={{ direction: "row", align: "center", gap: 8, shrink: 0, paddingX: 8, paddingY: 4, background: colors.elevated }}>
      <Text style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", fontSize: fontSize.xs, color: colors.red }}>{view.notice}</Text>
      <Button style={{ paddingX: 6, fontSize: fontSize.xs, color: colors.dim }} onpress={() => act(() => docker.dismissNotice(leafId))}>
        <Text>Dismiss</Text>
      </Button>
    </View>
  {/if}
  {#if view.failure !== null}
    <Unavailable failure={view.failure} onretry={() => act(() => docker.refresh())} />
  {:else if view.detail !== null}
    <DetailHeader
      detail={view.detail}
      {container}
      busy={container !== null && view.busy.has(container.id)}
      onback={() => act(() => docker.back(leafId))}
      ontab={(tab) => act(() => docker.setDetailTab(leafId, tab))}
      ontoggle={() => act(() => docker.containerAction(leafId, container!.id, toggleOf(container!.state)))}
      onrestart={() => act(() => docker.containerAction(leafId, container!.id, "restart"))}
      onshell={() => docker.shell(leafId, container!.id)}
      onremove={() => act(() => docker.handleKey(leafId, "x"))}
      onport={(port: Port) => docker.openPort(port)}
    />
    {#if view.detail.status === "error"}
      <Text style={{ padding: 16, fontSize: fontSize.xs, color: colors.red }}>{view.detail.message}</Text>
    {:else if view.detail.inspect === null}
      <Text style={{ padding: 16, fontSize: fontSize.xs, color: colors.dim }}>Loading…</Text>
    {:else if view.detail.tab === "logs"}
      <LogPane
        log={view.log}
        lines={logged.lines}
        matches={logged.matches}
        {width}
        focusRequested={focusRequest === "search"}
        onfocused={() => docker.focusServed(leafId)}
        ontyping={(typing) => docker.setTyping(leafId, typing)}
        onsearch={(search) => docker.setSearch(leafId, search)}
        onstep={(step) => docker.nextMatch(leafId, step)}
        onfollow={(follow) => docker.setFollow(leafId, follow)}
        onwrap={() => act(() => docker.toggleWrap(leafId))}
        oncopy={() => act(() => docker.copyLog(leafId))}
        onleave={takeKeyboard}
      />
    {:else}
      <InspectPage
        inspect={view.detail.inspect}
        revealed={view.detail.revealed}
        {narrow}
        onreveal={(name) => act(() => docker.toggleReveal(leafId, name))}
      />
    {/if}
  {:else}
    <Toolbar
      tab={view.tab}
      filter={view.filter}
      showStopped={view.showStopped}
      {narrow}
      focusRequested={focusRequest === "filter"}
      onfocused={() => docker.focusServed(leafId)}
      ontab={(tab) => act(() => docker.setTab(leafId, tab))}
      onfilter={(filter) => docker.setFilter(leafId, filter)}
      ontyping={(typing) => docker.setTyping(leafId, typing)}
      onstopped={() => act(() => docker.toggleStopped(leafId))}
      onreload={() => act(() => docker.refresh())}
      onleave={takeKeyboard}
    />
    <EntryList
      {entries}
      selected={view.selected}
      busy={view.busy}
      {width}
      empty={emptyText}
      onselect={(entry: ListEntry) => act(() => docker.select(leafId, entry.key))}
      onopen={(entry: ListEntry, tab) => act(() => docker.open(leafId, entry, tab))}
      onremove={(entry: ListEntry) => {
        docker.select(leafId, entry.key);
        docker.askRemove(leafId, entry);
      }}
      onaction={(id: string, action: ContainerAction) => act(() => docker.containerAction(leafId, id, action))}
      onshell={(id: string) => docker.shell(leafId, id)}
      onport={(port: Port) => docker.openPort(port)}
      oncompose={(group: ContainerGroup, action) => act(() => docker.compose(leafId, group, action))}
    />
  {/if}
</View>
