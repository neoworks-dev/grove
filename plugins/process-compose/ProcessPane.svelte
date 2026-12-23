<!--
  A process pane: the processes of the worktree's process-compose project beside the selected one's
  output and configuration. Below a width it shows one of the two. The project is watched only
  while the pane is drawn, and runs on after it is closed.
-->
<script lang="ts">
  import { View } from "@neoworks/svelte-gpui/ui";
  import { untrack } from "svelte";
  import type { KeymapService } from "../../kernel/keymap/service";
  import type { LayoutService } from "../layout/service";
  import { colors } from "../theme/tokens";
  import Detail from "./Detail.svelte";
  import { selectedRow } from "./model";
  import ProcessList from "./ProcessList.svelte";
  import type { ProcessComposeService } from "./service";
  import Toolbar from "./Toolbar.svelte";
  import Unavailable from "./Unavailable.svelte";

  interface Props {
    service: ProcessComposeService;
    keymap: KeymapService;
    layout: LayoutService;
    /** Opens a file in an editor. */
    openFile: (path: string) => void;
    /** The pane this is drawn in. */
    leafId?: string;
  }

  let { service, keymap, layout, openFile, leafId = "main" }: Props = $props();

  /** The width under which the pane shows one column. */
  const NARROW_WIDTH = 620;
  const LIST_WIDTH = 300;

  let width = $state(NARROW_WIDTH);
  /** Whether the one column of a narrow pane shows the detail. */
  let detailShown = $state(false);
  let tab = $state<"output" | "info">("output");
  let follow = $state(true);
  let list: ProcessList | undefined = $state();

  const directory = $derived(service.directory());
  const view = $derived(service.view(directory));
  const narrow = $derived(width < NARROW_WIDTH);
  const running = $derived(view.status === "running");
  const listed = $derived(view.status !== "not-installed" && view.status !== "no-file" && view.status !== "invalid" && view.status !== "loading");

  const row = $derived(selectedRow(view.rows, service.selected(leafId)));
  const name = $derived.by(() => {
    if (row === null) {
      return "";
    }
    return row.name;
  });
  const details = $derived.by(() => {
    if (directory === null || name === "") {
      return null;
    }
    return service.details(directory, name);
  });
  const lines = $derived.by(() => {
    if (directory === null || name === "") {
      return [];
    }
    return service.logLines(directory, name);
  });
  const replicas = $derived.by(() => {
    if (directory === null || name === "") {
      return 1;
    }
    return service.replicas(directory, name);
  });

  // Another process's output starts at its newest line.
  $effect(() => {
    void name;
    untrack(() => (follow = true));
  });

  // The project is watched while the pane is drawn.
  $effect(() => {
    if (directory === null) {
      return;
    }
    const watched = directory;
    return untrack(() => service.watch(watched));
  });

  // The output of the shown process is followed while it is on screen and a server runs.
  $effect(() => {
    const listedName = name;
    const hidden = narrow && !detailShown;
    if (directory === null || listedName === "" || !running || tab !== "output" || hidden) {
      return;
    }
    const watched = directory;
    return untrack(() => service.followLogs(watched, listedName));
  });

  // The pane that gets the focus takes the keyboard into its list, unless a box of it has it.
  const focused = $derived(layout.focusedLeafId === leafId);
  $effect(() => {
    if (focused && list !== undefined) {
      untrack(() => {
        if (!service.isTyping(leafId)) {
          list?.focus();
        }
      });
    }
  });

  // A box that goes away with the pane does not say that it lost the keyboard.
  $effect(() => {
    const drawnIn = leafId;
    return () => service.setTyping(drawnIn, false);
  });

  /** The list takes the whole of a narrow pane, else a column beside the detail. */
  const listColumn = $derived.by(() => {
    if (narrow) {
      return { flex: 1, minHeight: 0 };
    }
    return { width: LIST_WIDTH, shrink: 0, minHeight: 0, borderRightWidth: 1, borderColor: colors.lineFaint };
  });

  /** Selects a process and, in a narrow pane, shows it. */
  function open(chosen: string): void {
    service.select(leafId, chosen);
    detailShown = true;
    follow = true;
  }

  /** The keys of the list that act on the selected process. Answers whether the key is one. */
  function keyed(key: string): boolean {
    if (directory === null || name === "") {
      return false;
    }
    if (key === "s") {
      void service.startProcess(directory, name);
    } else if (key === "x") {
      void service.stopProcess(directory, name);
    } else if (key === "r") {
      void service.restartProcess(directory, name);
    } else if (key === "+" || key === "=") {
      void service.scaleProcess(directory, name, replicas + 1);
    } else if (key === "-") {
      void service.scaleProcess(directory, name, replicas - 1);
    } else if (key === "i") {
      tab = "info";
      detailShown = true;
    } else if (key === "o") {
      tab = "output";
      detailShown = true;
    } else if (key === "f") {
      follow = !follow;
    } else if (key === "c") {
      void service.clearLogs(directory, name);
    } else if (key === "Escape") {
      detailShown = false;
    } else if (key === "S") {
      void service.startProject(directory);
    } else if (key === "X") {
      void service.stopProject(directory);
    } else {
      return false;
    }
    return true;
  }

  /** Runs an action of the project, if a worktree is open. */
  function withDirectory(action: (path: string) => void): void {
    if (directory !== null) {
      action(directory);
    }
  }
</script>

<View style={{ flex: 1, minHeight: 0, background: colors.surface }} onresize={(box) => (width = box.width)}>
  <Toolbar
    {view}
    onstart={() => withDirectory((path) => void service.startProject(path))}
    onstop={() => withDirectory((path) => void service.stopProject(path))}
    onreload={() => withDirectory((path) => void service.reload(path))}
    onpick={(file: string) => withDirectory((path) => void service.pickFile(path, file))}
  />
  {#if view.status === "not-installed"}
    <Unavailable
      title="process-compose is not installed"
      hint="Install it, or point GROVE_PROCESS_COMPOSE at the program."
      code="go install github.com/f1bonacc1/process-compose@latest"
      action="Look again"
      onaction={() => withDirectory((path) => void service.refresh(path))}
    />
  {:else if view.status === "no-file"}
    <Unavailable
      title="No compose file in this worktree"
      hint="Add a process-compose.yaml at the root of the worktree."
      code=""
      action="Look again"
      onaction={() => withDirectory((path) => void service.refresh(path))}
    />
  {:else if view.status === "invalid"}
    <Unavailable
      title={`${view.file} does not load`}
      hint="It is checked again when it changes."
      code={view.message}
      action="Open the file"
      onaction={() => withDirectory((path) => openFile(`${path}/${view.file}`))}
    />
  {:else if listed && row !== null}
    <View style={{ direction: "row", flex: 1, minHeight: 0 }}>
      {#if !narrow || !detailShown}
        <View style={listColumn}>
          <ProcessList
            bind:this={list}
            rows={view.rows}
            selected={name}
            filterRequested={service.filterRequested(leafId)}
            onfilterfocused={() => service.filterServed()}
            onselect={(chosen: string) => service.select(leafId, chosen)}
            onopen={open}
            onaction={keyed}
            ontyping={(value: boolean) => service.setTyping(leafId, value)}
            {keymap}
          />
        </View>
      {/if}
      {#if !narrow || detailShown}
        <Detail
          {row}
          {details}
          {lines}
          {running}
          {replicas}
          {tab}
          {follow}
          {narrow}
          onback={() => (detailShown = false)}
          ontab={(chosen) => (tab = chosen)}
          onfollow={(value: boolean) => (follow = value)}
          onstart={() => keyed("s")}
          onstop={() => keyed("x")}
          onrestart={() => keyed("r")}
          onscale={(count: number) => withDirectory((path) => void service.scaleProcess(path, name, count))}
          onclear={() => keyed("c")}
          ontyping={(value: boolean) => service.setTyping(leafId, value)}
        />
      {/if}
    </View>
  {/if}
</View>
