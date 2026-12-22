// The `layout` service: the split tree of the main area and the operations on it. The tree is
// Grove's, from `layoutTree.ts`; this class owns the current root and the focused pane, and
// answers the questions the split components ask their host (`LayoutHost`). A leaf names a pane
// type, which is the key of an entry in the frame's `main` slot, so any plugin that registers
// into `main` can be shown in a pane. State is plain fields with a change signal, never `$state`.

import { Service, type Context } from "@neoworks/extension-system";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { LayoutHost } from "./host";
import {
  createLeaf,
  findLeaf,
  leaves,
  moveLeaf,
  removeLeaf,
  resizeGutter,
  splitLeaf,
  updateLeafState,
  type DropZone,
  type LayoutNode,
  type SplitDirection,
} from "./layoutTree";
import { neighbourOf, type PaneDirection } from "./paneNeighbour";
import type { LayoutStore, SavedLayout } from "./store";
import { nextZoom, ZOOM_FIELD, zoomOfState, type ZoomDirection } from "./zoom";

/** How long the layout waits after a change before it is written, so a drag is written once. */
const SAVE_DELAY_MS = 500;

declare module "@neoworks/extension-system" {
  interface Context {
    layout: LayoutService;
  }
}

/** No pane may be squeezed under a readable width. */
const MIN_PANE_PX = 120;

/** Called with the new pane and the pane it was split from. */
export type PaneSplitListener = (newLeafId: string, sourceLeafId: string) => void;

/** Called with a pane that was closed. By then the focus is on a pane that is still open. */
export type PaneClosedListener = (leafId: string) => void;

export class LayoutService extends Service implements LayoutHost {
  private rootNode: LayoutNode;
  private focusedId: string;
  /** What the parts of the window outside the tree keep with the layout, by name. */
  private extras: Record<string, unknown> = {};
  private collapsingId: string | null = null;
  private newPaneTypeId: string | null;
  private splitListeners: PaneSplitListener[] = [];
  private closedListeners: PaneClosedListener[] = [];
  private changes: ChangeSignal = createChangeSignal();
  /** Where the layout is kept between runs, once `restoreFrom` was given one. */
  private store: LayoutStore | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Settles once the layout of the last run, or of the project last shown, is in place. */
  private restoring: Promise<void> = Promise.resolve();
  private restoredFromSave = false;
  /** The project whose layout is shown, or null before a folder is open. */
  private project: string | null = null;
  /** Project switches whose layout is not in place yet; nothing is saved meanwhile. */
  private switching = 0;
  private projectListeners = new Set<(restored: boolean) => void>();
  private defaultPaneTypeId: string;

  /** `newPaneTypeId` is what a split opens; null opens another pane of the type that was split. */
  constructor(ctx: Context, defaultPaneTypeId: string, newPaneTypeId: string | null) {
    super(ctx, "layout");
    const first = createLeaf(defaultPaneTypeId);
    this.rootNode = first;
    this.focusedId = first.id;
    this.newPaneTypeId = newPaneTypeId;
    this.defaultPaneTypeId = defaultPaneTypeId;
  }

  /**
   * Shows the layout kept for a project, such as the opened folder, after keeping the one shown
   * under its own project. The first project opened in a run takes over the layout already shown
   * when it has none of its own; any other project without one starts from a single default pane.
   * The layout shown is snapshotted right away, so changes made to it while the new one loads are
   * not kept.
   */
  showProject(project: string): Promise<void> {
    if (project === this.project) {
      return this.restoring;
    }
    const previous = this.project;
    const leaving: SavedLayout = { root: this.rootNode, focusedLeafId: this.focusedId, extras: this.extras };
    this.project = project;
    this.switching += 1;
    this.cancelPendingSave();
    this.restoring = this.restoring.then(() => this.enterProject(previous, leaving, project));
    return this.restoring;
  }

  /** Calls `listener` each time a project's layout is in place, with whether it was a kept one. */
  onProjectShown(listener: (restored: boolean) => void): () => void {
    return this.ctx.effect(() => {
      this.projectListeners.add(listener);
      return () => {
        this.projectListeners.delete(listener);
      };
    }, "layout.onProjectShown");
  }

  /** Keeps the layout left behind and puts the project's own in place, unless another switch overtook this one. */
  private async enterProject(previous: string | null, leaving: SavedLayout, project: string): Promise<void> {
    try {
      const store = this.store;
      if (store === null) {
        return;
      }
      if (previous !== null) {
        await store.save(leaving, previous).catch((error) => {
          this.ctx.logger.warn(`layout: could not save the layout of ${previous}: ${String(error)}`);
        });
      }
      const saved = await store.load(project).catch((error) => {
        this.ctx.logger.warn(`layout: could not read the layout of ${project}: ${String(error)}`);
        return null;
      });
      if (this.project !== project) {
        return;
      }
      this.putInPlace(saved, previous === null);
    } finally {
      this.switching -= 1;
    }
    if (this.project === project) {
      this.changed();
      for (const listener of [...this.projectListeners]) {
        listener(this.restoredFromSave);
      }
    }
  }

  /** Shows a project's kept layout; without one, the layout shown when `adoptShown`, else a single default pane. */
  private putInPlace(saved: SavedLayout | null, adoptShown: boolean): void {
    if (saved !== null) {
      this.take(saved);
      return;
    }
    if (adoptShown) {
      return;
    }
    const first = createLeaf(this.defaultPaneTypeId);
    this.rootNode = first;
    this.focusedId = first.id;
    this.extras = {};
    this.restoredFromSave = false;
  }

  /** Shows a kept layout as the one in place. */
  private take(saved: SavedLayout): void {
    this.rootNode = saved.root;
    this.focusedId = saved.focusedLeafId;
    this.extras = {};
    if (saved.extras !== undefined) {
      this.extras = saved.extras;
    }
    this.restoredFromSave = true;
  }

  /** Drops a save that is waiting to run. */
  private cancelPendingSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  /**
   * Puts back the layout the store kept from the last run, and keeps every change in it from then
   * on. A layout that cannot be read leaves the default one.
   */
  restoreFrom(store: LayoutStore): Promise<void> {
    this.restoring = this.restore(store);
    return this.restoring;
  }

  /** Settles once the layout of the last run is in place, so a plugin opening panes at start does not race it. */
  ready(): Promise<void> {
    return this.restoring;
  }

  /** Whether the layout shown is the one kept from the last run, rather than the default. */
  wasRestored(): boolean {
    return this.restoredFromSave;
  }

  /** Reads the kept layout and shows it, then starts keeping changes. */
  private async restore(store: LayoutStore): Promise<void> {
    try {
      const saved = await store.load();
      if (saved !== null) {
        this.take(saved);
        this.changes.notify();
      }
    } catch (error) {
      this.ctx.logger.warn(`layout: could not read the saved layout: ${String(error)}`);
    }
    this.store = store;
  }

  /** Reruns the layout's readers, and keeps the layout a moment later, once a drag or a burst of changes is over. */
  private changed(): void {
    this.changes.notify();
    if (this.store === null) {
      return;
    }
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => this.save(), SAVE_DELAY_MS);
  }

  /** Writes the layout as it is now. */
  private save(): void {
    this.saveTimer = null;
    const store = this.store;
    if (store === null || this.switching > 0) {
      return;
    }
    store.save({ root: this.rootNode, focusedLeafId: this.focusedId, extras: this.extras }, this.project).catch((error) => {
      this.ctx.logger.warn(`layout: could not save the layout: ${String(error)}`);
    });
  }

  /** The tree of panes. Reactive. */
  get root(): LayoutNode {
    this.changes.track();
    return this.rootNode;
  }

  /** The id of the focused pane. Reactive. */
  get focusedLeafId(): string {
    this.changes.track();
    return this.focusedId;
  }

  /** The pane a drag has squeezed past its collapse point, hidden until the drag ends. Reactive. */
  get collapsingLeafId(): string | null {
    this.changes.track();
    return this.collapsingId;
  }

  set collapsingLeafId(leafId: string | null) {
    this.collapsingId = leafId;
    this.changed();
  }

  /** How many panes are open. Reactive. */
  leafCount(): number {
    return leaves(this.root).length;
  }

  /** The ids of every pane, in reading order. Reactive. */
  leafIds(): string[] {
    return leaves(this.root).map((leaf) => leaf.id);
  }

  /** The pane type a pane shows, or undefined for an id that names no pane. Reactive. */
  paneTypeOf(leafId: string): string | undefined {
    return findLeaf(this.root, leafId)?.paneTypeId;
  }

  /** Hears of every split, so a plugin can fill the new pane from the one it came from. */
  onPaneSplit(listener: PaneSplitListener): () => void {
    this.splitListeners.push(listener);
    return () => {
      this.splitListeners = this.splitListeners.filter((candidate) => candidate !== listener);
    };
  }

  /** Hears of every pane that closes, so a plugin can let go of what it kept for it. */
  onPaneClosed(listener: PaneClosedListener): () => void {
    this.closedListeners.push(listener);
    return () => {
      this.closedListeners = this.closedListeners.filter((candidate) => candidate !== listener);
    };
  }

  /**
   * What a pane keeps about what it shows, such as the session an agent pane follows. Empty for
   * a pane that keeps nothing or an id that names no pane. Reactive.
   */
  paneState(leafId: string): Record<string, unknown> {
    const leaf = findLeaf(this.root, leafId);
    if (!leaf || !leaf.paneState) {
      return {};
    }
    return leaf.paneState;
  }

  /** What a part of the window outside the tree kept under a name with the layout shown, or undefined. Reactive. */
  extra(name: string): unknown {
    this.changes.track();
    return this.extras[name];
  }

  /** Keeps a value under a name with the layout shown, for a part of the window outside the tree. */
  setExtra(name: string, value: unknown): void {
    this.extras = { ...this.extras, [name]: value };
    this.changed();
  }

  /** Records what a pane shows, keeping the fields of `patch` over what it kept before. */
  setPaneState(leafId: string, patch: Record<string, unknown>): void {
    if (!findLeaf(this.rootNode, leafId)) {
      return;
    }
    this.rootNode = updateLeafState(this.rootNode, leafId, patch);
    this.changed();
  }

  /** How far a pane is zoomed, 1 for as drawn. Kept in its state, so it moves with the pane. Reactive. */
  zoomOf(leafId: string): number {
    return zoomOfState(this.paneState(leafId));
  }

  /** Zooms the focused pane one step in or out. */
  zoomFocused(direction: ZoomDirection): void {
    const leafId = this.focusedLeafId;
    this.setPaneState(leafId, { [ZOOM_FIELD]: nextZoom(this.zoomOf(leafId), direction) });
  }

  /** Puts the focused pane back to its drawn size. */
  resetFocusedZoom(): void {
    this.setPaneState(this.focusedLeafId, { [ZOOM_FIELD]: 1 });
  }

  /**
   * Splits the focused pane and focuses the new one. The new pane is of `paneTypeId` when one is
   * given, else of the configured type, else of the type that was split, as a split of an editor
   * is another editor.
   */
  splitFocused(direction: SplitDirection, paneTypeId?: string): void {
    const source = findLeaf(this.rootNode, this.focusedId);
    if (!source) {
      return;
    }
    let newPaneType = source.paneTypeId;
    if (paneTypeId !== undefined) {
      newPaneType = paneTypeId;
    } else if (this.newPaneTypeId !== null) {
      newPaneType = this.newPaneTypeId;
    }
    const created = createLeaf(newPaneType);
    this.rootNode = splitLeaf(this.rootNode, source.id, direction, created, "after");
    this.focusedId = created.id;
    this.changed();
    for (const listener of this.splitListeners) {
      listener(created.id, source.id);
    }
  }

  /** Gives a pane the focus; ids that name no pane are ignored. */
  focus(leafId: string): void {
    if (!findLeaf(this.rootNode, leafId)) {
      return;
    }
    this.focusedId = leafId;
    this.changed();
  }

  /** Moves the focus to the next pane in reading order, wrapping at the end. */
  focusNext(): void {
    const panes = leaves(this.rootNode);
    const index = panes.findIndex((pane) => pane.id === this.focusedId);
    this.focus(panes[(index + 1) % panes.length].id);
  }

  /** Moves the focus to the pane on one side of the focused one; at the edge of the layout it stays. */
  focusDirection(direction: PaneDirection): void {
    const neighbour = neighbourOf(this.rootNode, this.focusedId, direction);
    if (neighbour === null) {
      return;
    }
    this.focus(neighbour);
  }

  /** Closes the focused pane. */
  closeFocused(): void {
    this.closeLeaf(this.focusedId);
  }

  /** Closes a pane and gives its space to its siblings. The last pane stays: the tree is never empty. */
  closeLeaf(leafId: string): void {
    const remaining = removeLeaf(this.rootNode, leafId);
    this.collapsingId = null;
    if (remaining === null) {
      this.changed();
      return;
    }
    this.rootNode = remaining;
    if (!findLeaf(remaining, this.focusedId)) {
      this.focusedId = leaves(remaining)[0].id;
    }
    this.changed();
    for (const listener of this.closedListeners) {
      listener(leafId);
    }
  }

  /** A dragged pane was dropped on another: it swaps places in the middle, or splits it at an edge. */
  dropPane(draggedLeafId: string, targetLeafId: string, zone: DropZone): void {
    this.rootNode = moveLeaf(this.rootNode, draggedLeafId, targetLeafId, zone);
    this.focusedId = draggedLeafId;
    this.changed();
  }

  /** Panes here share the window by fractions; none holds a fixed size. */
  fixedSizePx(): number | null {
    return null;
  }

  /** The least a pane may shrink to. */
  minSizePx(): number {
    return MIN_PANE_PX;
  }

  /** Moves the boundary between two children of a split. */
  resize(splitId: string, gutterIndex: number, deltaFraction: number, minBefore: number, minAfter: number): void {
    this.rootNode = resizeGutter(this.rootNode, splitId, gutterIndex, deltaFraction, minBefore, minAfter);
    this.changed();
  }

  /** Panes here never hold pixels, so there is nothing to record. */
  setFixedSizePx(): void {}
}

