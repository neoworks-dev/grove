// The Docker plugin: the `docker` service, the `docker` pane type in the `main` slot, and the
// commands and keys that open it and act on the selected container. The engine is read through the
// Rust host (`src/docker/`); shells and Compose run in terminal panes.

import type { Context } from "@neoworks/extension-system";
import { clipboard } from "@neoworks/svelte-gpui";
import cube from "@phosphor-icons/core/regular/cube.svg";
import { openUrlOnHost } from "../github/host";
import { DockerClient } from "./client";
import DockerPane from "./DockerPane.svelte";
import { gpuiDockerHost } from "./host";
import type { Tab } from "./model";
import { DOCKER_PANE_TYPE, DockerService, type ContainerAction } from "./service";

export const docker = {
  name: "docker",
  inject: ["slots", "commands", "keymap", "workspace", "layout", "terminal"],
  apply(ctx: Context) {
    const service = new DockerService(ctx, {
      client: new DockerClient(gpuiDockerHost()),
      layout: ctx.layout,
      folder: () => ctx.workspace.folder(),
      onFolderChange: (listener) => ctx.workspace.onSelectionChange(listener),
      runInTerminal: (command) => ctx.terminal.openInPane("column", command),
      openUrl: openUrlOnHost,
      copy: (text) => void clipboard.write(text),
      schedule: (run, delay) => {
        const timer = setTimeout(run, delay);
        return () => clearTimeout(timer);
      },
    });
    ctx.slots.register("main", {
      id: "docker",
      key: DOCKER_PANE_TYPE,
      component: DockerPane,
      props: {
        title: (leafId: string) => service.paneTitle(leafId),
        icon: cube,
        docker: service,
        keymap: ctx.keymap,
        layout: ctx.layout,
      },
    });
    ctx.keymap.allowBareKeys(() => service.acceptsLeaderKey());
    ctx.keymap.describeGroup("leader d", "docker");
    registerCommands(ctx, service);
    registerContainerCommands(ctx, service);
  },
};

/** Registers the commands that open the pane on a list, and their keys. */
function registerCommands(ctx: Context, service: DockerService): void {
  const lists: { tab: Tab; title: string; key: string }[] = [
    { tab: "containers", title: "Docker: Containers", key: "c" },
    { tab: "images", title: "Docker: Images", key: "i" },
    { tab: "volumes", title: "Docker: Volumes", key: "v" },
    { tab: "networks", title: "Docker: Networks", key: "n" },
  ];
  ctx.commands.register({
    id: "docker.show",
    title: "Docker: Open",
    group: "Docker",
    keywords: "docker podman compose containers",
    run: () => {
      service.openPane();
    },
  });
  ctx.keymap.bind([{ id: "docker.show", keys: "leader d d", command: "docker.show", description: "Docker" }]);
  for (const list of lists) {
    const id = `docker.${list.tab}`;
    ctx.commands.register({
      id,
      title: list.title,
      group: "Docker",
      keywords: "podman list",
      run: () => service.show(list.tab),
    });
    ctx.keymap.bind([{ id, keys: `leader d ${list.key}`, command: id, description: list.title.replace("Docker: ", "") }]);
  }
}

/** Registers the commands that act on the container selected or open in the focused pane. */
function registerContainerCommands(ctx: Context, service: DockerService): void {
  const hasContainer = () => service.focusedContainer() !== null;
  const actions: { action: ContainerAction; title: string }[] = [
    { action: "start", title: "Docker: Start container" },
    { action: "stop", title: "Docker: Stop container" },
    { action: "restart", title: "Docker: Restart container" },
  ];
  for (const { action, title } of actions) {
    ctx.commands.register({
      id: `docker.${action}`,
      title,
      group: "Docker",
      when: hasContainer,
      run: async () => {
        const focused = service.focusedContainer();
        if (focused !== null) {
          await service.containerAction(focused.leafId, focused.row.id, action);
        }
      },
    });
  }
  ctx.commands.register({
    id: "docker.logs",
    title: "Docker: Follow container logs",
    group: "Docker",
    when: hasContainer,
    run: async () => {
      const focused = service.focusedContainer();
      if (focused !== null) {
        await service.open(focused.leafId, { type: "container", key: `container:${focused.row.id}`, row: focused.row }, "logs");
      }
    },
  });
  ctx.commands.register({
    id: "docker.shell",
    title: "Docker: Open shell in container",
    group: "Docker",
    when: hasContainer,
    run: () => {
      const focused = service.focusedContainer();
      if (focused !== null) {
        service.shell(focused.leafId, focused.row.id);
      }
    },
  });
}
