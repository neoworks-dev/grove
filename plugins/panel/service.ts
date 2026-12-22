// The `panel` service: whether the bottom panel is open and which tab it shows. The tabs are
// not registered here. A plugin adds one by registering into the keyed `panel.bottom` slot with
// the tab's id as the key and its title and icon in the entry's props, and the panel draws one
// tab per entry. Both are kept with each project's layout, so a panel closed stays closed.

import { Service, type Context } from "@neoworks/extension-system";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";

declare module "@neoworks/extension-system" {
  interface Context {
    panel: PanelService;
  }
}

/** Where the panel keeps its state between runs: the layout's per-project file. */
export interface PanelKeeper {
  extra(name: string): unknown;
  setExtra(name: string, value: unknown): void;
  /** Settles once the layout of the last run is in place. */
  ready(): Promise<void>;
  /** Calls the listener each time a project's layout is in place. */
  onProjectShown(listener: (restored: boolean) => void): () => void;
}

/** The name the panel's state is kept under in the layout. */
const KEPT_NAME = "panel";

export class PanelService extends Service {
  private openState: boolean;
  private openAtStart: boolean;
  private activeTabId = "";
  private changes: ChangeSignal = createChangeSignal();

  constructor(
    ctx: Context,
    openAtStart: boolean,
    private keeper: PanelKeeper | null = null,
  ) {
    super(ctx, "panel");
    this.openAtStart = openAtStart;
    this.openState = openAtStart;
    if (keeper !== null) {
      void keeper.ready().then(() => this.takeKept());
      keeper.onProjectShown(() => this.takeKept());
    }
  }

  /** Whether the panel is showing. Reactive. */
  isOpen(): boolean {
    this.changes.track();
    return this.openState;
  }

  /** The id of the tab last chosen; empty until one is. The panel falls back to its first tab. Reactive. */
  activeId(): string {
    this.changes.track();
    return this.activeTabId;
  }

  /** Shows the panel. */
  open(): void {
    this.openState = true;
    this.changed();
  }

  /** Hides the panel. */
  close(): void {
    this.openState = false;
    this.changed();
  }

  /** Shows the panel if it is hidden, hides it if it is showing. */
  toggle(): void {
    this.openState = !this.openState;
    this.changed();
  }

  /** Chooses the tab to show. */
  select(tabId: string): void {
    this.activeTabId = tabId;
    this.changed();
  }

  /** Reruns the readers and keeps the state with the layout. */
  private changed(): void {
    this.changes.notify();
    if (this.keeper === null) {
      return;
    }
    this.keeper.setExtra(KEPT_NAME, { open: this.openState, tab: this.activeTabId });
  }

  /** Takes the state the layout shown kept, or the start state when it kept none. */
  private takeKept(): void {
    if (this.keeper === null) {
      return;
    }
    const kept = this.keeper.extra(KEPT_NAME);
    this.openState = this.openAtStart;
    this.activeTabId = "";
    if (typeof kept === "object" && kept !== null) {
      const fields = kept as Record<string, unknown>;
      if (typeof fields.open === "boolean") {
        this.openState = fields.open;
      }
      if (typeof fields.tab === "string") {
        this.activeTabId = fields.tab;
      }
    }
    this.changes.notify();
  }
}
