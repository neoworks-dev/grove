// The `harpoon` service: a short list of marked files per worktree, each with the cursor position
// last seen in it, and the jumps between them. A position is recorded as the cursor moves, so it
// is the one the file had when it was left. State is plain fields with a change signal.

import { Service, type Context } from "@neoworks/extension-system";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { SplitDirection } from "../layout/layoutTree";
import { EDITOR_PANE_TYPE, type BufferInfo, type CursorInfo, type DocumentEvent } from "../editor/service";
import { moveMark, renameMarks, slotOf, stepSlot, type Mark } from "./model";
import type { HarpoonStore, MarkLists } from "./store";

declare module "@neoworks/extension-system" {
  interface Context {
    harpoon: HarpoonService;
  }
}

/** How long a moving cursor must rest before its position is written. */
const SAVE_DELAY_MS = 500;
/** How long a notice stays in the status bar. */
const NOTICE_MS = 3000;

/** What harpoon needs of the editor. */
export interface MarkedEditor {
  active(): BufferInfo | null;
  lastFocusedPath(): string | null;
  buffers(): BufferInfo[];
  bufferAt(path: string): BufferInfo | null;
  cursorOf(documentId: number): CursorInfo | null;
  reveal(path: string, line: number, character: number): Promise<void>;
  closeTab(leafId: string, documentId: number): Promise<boolean>;
  activeIn(leafId: string): BufferInfo | null;
  onDocumentEvent(handler: (event: DocumentEvent) => void): () => void;
}

/** What harpoon needs of the layout, to open a marked file in a split. */
export interface MarkedPanes {
  readonly focusedLeafId: string;
  leafIds(): string[];
  paneTypeOf(leafId: string): string | undefined;
  focus(leafId: string): void;
  splitFocused(direction: SplitDirection, paneTypeId?: string): void;
}

export interface HarpoonDependencies {
  store: HarpoonStore;
  editor: MarkedEditor;
  panes: MarkedPanes;
  /** The path of the worktree shown, whose list is the one in use; null while no folder is open. */
  worktreePath(): string | null;
  /** Whether there is a file at a path. */
  exists(path: string): Promise<boolean>;
}

export class HarpoonService extends Service {
  private lists: MarkLists = {};
  /** Settles once the kept marks are read; changes wait for it, so none is written over them. */
  private loading: Promise<void>;
  private readable = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeText = "";
  private menuShown = false;
  private missingPaths = new Set<string>();
  /** The slot last jumped to, where next and previous go on from when the open file has no mark. */
  private lastSlot = -1;
  private changes: ChangeSignal = createChangeSignal();

  constructor(
    ctx: Context,
    private dependencies: HarpoonDependencies,
  ) {
    super(ctx, "harpoon");
    this.loading = this.load();
    ctx.effect(() => dependencies.editor.onDocumentEvent((event) => this.handleDocumentEvent(event)), "harpoon.cursor");
    ctx.effect(() => () => this.stopTimers(), "harpoon.timers");
  }

  /** Settles once the kept marks are read. */
  ready(): Promise<void> {
    return this.loading;
  }

  /** The marks of the worktree shown, in slot order. Reactive. */
  marks(): Mark[] {
    this.changes.track();
    const worktreePath = this.dependencies.worktreePath();
    if (worktreePath === null) {
      return [];
    }
    const marks = this.lists[worktreePath];
    if (marks === undefined) {
      return [];
    }
    return marks;
  }

  /** The file the editor shows, or showed last while another kind of pane has the focus; null for none. Reactive. */
  currentPath(): string | null {
    const active = this.dependencies.editor.active();
    if (active !== null && active.path !== "") {
      return active.path;
    }
    return this.dependencies.editor.lastFocusedPath();
  }

  /** The slot of the open file, or -1 when it has no mark. Reactive. */
  currentSlot(): number {
    const path = this.currentPath();
    if (path === null) {
      return -1;
    }
    return slotOf(this.marks(), path);
  }

  /** What the status bar says for a moment, such as that a file is marked already; empty otherwise. Reactive. */
  notice(): string {
    this.changes.track();
    return this.noticeText;
  }

  /** The folder the marks' paths are shown relative to. */
  worktreePath(): string | null {
    return this.dependencies.worktreePath();
  }

  /** Marks the open file at the end of the list, or says that it is marked already. */
  async add(): Promise<void> {
    await this.loading;
    const worktreePath = this.dependencies.worktreePath();
    const path = this.currentPath();
    if (worktreePath === null || path === null) {
      this.say("Open a file in a folder to mark it");
      return;
    }
    const marks = this.marks();
    const slot = slotOf(marks, path);
    if (slot !== -1) {
      this.say(`Already marked as ${slot + 1}`);
      return;
    }
    this.replace([...marks, { path, ...this.cursorIn(path) }]);
    this.say(`Marked as ${marks.length + 1}`);
  }

  /** Takes the mark off the open file. */
  async removeCurrent(): Promise<void> {
    await this.loading;
    const slot = this.currentSlot();
    if (slot === -1) {
      this.say("This file is not marked");
      return;
    }
    this.removeSlot(slot);
    this.say("Mark removed");
  }

  /** Takes the mark in a slot out of the list; the ones after it move up. */
  removeSlot(slot: number): void {
    const marks = this.marks();
    if (slot < 0 || slot >= marks.length) {
      return;
    }
    this.lastSlot = -1;
    this.replace(marks.filter((_mark, index) => index !== slot));
  }

  /** Takes every mark of the worktree shown off. */
  async clear(): Promise<void> {
    await this.loading;
    this.lastSlot = -1;
    this.replace([]);
    this.say("Marks cleared");
  }

  /** Moves the mark in one slot to another. */
  move(from: number, to: number): void {
    const marks = this.marks();
    const moved = moveMark(marks, from, to);
    if (moved !== marks) {
      this.lastSlot = -1;
      this.replace(moved);
    }
  }

  /** Shows the file marked in a slot with its cursor where it was left. */
  async goTo(slot: number): Promise<void> {
    const mark = await this.usableMark(slot);
    if (mark === null) {
      return;
    }
    // The open file's cursor is where the user is now, which a jump to it must not undo.
    const { editor, panes } = this.dependencies;
    if (editor.activeIn(panes.focusedLeafId)?.path === mark.path) {
      return;
    }
    await editor.reveal(mark.path, mark.line, mark.column);
  }

  /** Jumps to the mark after (1) or before (-1) the open file's, wrapping and passing over missing files. */
  async step(direction: 1 | -1): Promise<void> {
    await this.loading;
    await this.findMissing();
    let from = this.currentSlot();
    if (from === -1) {
      from = this.lastSlot;
    }
    const slot = stepSlot(this.marks(), from, direction, (mark) => !this.missingPaths.has(mark.path));
    if (slot === -1) {
      this.say("No marked file to go to");
      return;
    }
    await this.goTo(slot);
  }

  /** Splits the editor, beside it for `row` and below it for `column`, and shows a slot's file in the new pane. */
  async openInSplit(slot: number, direction: SplitDirection): Promise<void> {
    const mark = await this.usableMark(slot);
    if (mark === null) {
      return;
    }
    const { editor, panes } = this.dependencies;
    if (panes.paneTypeOf(panes.focusedLeafId) !== EDITOR_PANE_TYPE) {
      const editorLeaf = panes.leafIds().find((leafId) => panes.paneTypeOf(leafId) === EDITOR_PANE_TYPE);
      if (editorLeaf !== undefined) {
        panes.focus(editorLeaf);
      }
    }
    panes.splitFocused(direction, EDITOR_PANE_TYPE);
    const newLeaf = panes.focusedLeafId;
    // A split starts with the file it was split from; only the marked one is wanted here.
    const inherited = editor.activeIn(newLeaf);
    await editor.reveal(mark.path, mark.line, mark.column);
    if (inherited !== null && inherited.path !== mark.path) {
      await editor.closeTab(newLeaf, inherited.id);
    }
  }

  /** Whether the quick menu is showing. Reactive. */
  isMenuOpen(): boolean {
    this.changes.track();
    return this.menuShown;
  }

  /** Shows the quick menu. */
  openMenu(): void {
    this.menuShown = true;
    this.changes.notify();
    void this.findMissing();
  }

  /** Closes the quick menu. */
  closeMenu(): void {
    if (!this.menuShown) {
      return;
    }
    this.menuShown = false;
    this.changes.notify();
  }

  /** Whether a mark's file was gone when last looked for. Reactive. */
  isMissing(path: string): boolean {
    this.changes.track();
    return this.missingPaths.has(path);
  }

  /** Looks again for the marked files, so the ones deleted show as missing. */
  async findMissing(): Promise<void> {
    await this.loading;
    const missing = new Set<string>();
    for (const mark of this.marks()) {
      if (!(await this.dependencies.exists(mark.path))) {
        missing.add(mark.path);
      }
    }
    this.missingPaths = missing;
    this.changes.notify();
  }

  /** Has the marks of every worktree follow a file or folder that was renamed or moved. */
  async followMove(from: string, to: string): Promise<void> {
    await this.loading;
    let followed = false;
    for (const [worktreePath, marks] of Object.entries(this.lists)) {
      if (!marks.some((mark) => mark.path === from || mark.path.startsWith(`${from}/`))) {
        continue;
      }
      this.lists[worktreePath] = renameMarks(marks, from, to);
      followed = true;
    }
    if (followed) {
      this.changes.notify();
      this.save();
    }
  }

  /** The mark in a slot when its file is there; otherwise says why not and resolves to null. */
  private async usableMark(slot: number): Promise<Mark | null> {
    await this.loading;
    const mark = this.marks()[slot];
    if (mark === undefined) {
      this.say(`Nothing marked as ${slot + 1}`);
      return null;
    }
    this.lastSlot = slot;
    if (!(await this.dependencies.exists(mark.path))) {
      this.missingPaths.add(mark.path);
      this.say(`${nameOf(mark.path)} is missing`);
      return null;
    }
    this.missingPaths.delete(mark.path);
    return mark;
  }

  /** Where the cursor of the open document for a path is, the start of the file when it never moved. */
  private cursorIn(path: string): { line: number; column: number } {
    const document = this.dependencies.editor.bufferAt(path);
    if (document === null) {
      return { line: 0, column: 0 };
    }
    const cursor = this.dependencies.editor.cursorOf(document.id);
    if (cursor === null) {
      return { line: 0, column: 0 };
    }
    return { line: cursor.row, column: cursor.column };
  }

  /** Records where the cursor went in a marked file, in every list that has it. */
  private handleDocumentEvent(event: DocumentEvent): void {
    if (event.type !== "selections") {
      return;
    }
    const document = this.dependencies.editor.buffers().find((buffer) => buffer.id === event.id);
    if (document === undefined) {
      return;
    }
    let moved = false;
    for (const marks of Object.values(this.lists)) {
      const mark = marks.find((candidate) => candidate.path === document.path);
      if (mark === undefined || (mark.line === event.row && mark.column === event.column)) {
        continue;
      }
      mark.line = event.row;
      mark.column = event.column;
      moved = true;
    }
    if (moved) {
      this.changes.notify();
      this.saveSoon();
    }
  }

  /** Puts a new list in place for the worktree shown and writes it. */
  private replace(marks: Mark[]): void {
    const worktreePath = this.dependencies.worktreePath();
    if (worktreePath === null) {
      return;
    }
    this.lists[worktreePath] = marks;
    this.changes.notify();
    this.save();
  }

  /** Reads the kept marks. When the file cannot be read, nothing is written over it. */
  private async load(): Promise<void> {
    try {
      this.lists = await this.dependencies.store.load();
      this.readable = true;
      this.changes.notify();
    } catch (error) {
      this.ctx.logger.warn(`harpoon: could not read the marks: ${String(error)}`);
    }
  }

  /** Writes the marks once the cursor has rested. */
  private saveSoon(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => this.save(), SAVE_DELAY_MS);
  }

  /** Writes the marks now. */
  private save(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.readable) {
      return;
    }
    this.dependencies.store.save(this.lists).catch((error) => {
      this.ctx.logger.warn(`harpoon: could not save the marks: ${String(error)}`);
    });
  }

  /** Shows a sentence in the status bar for a moment. */
  private say(text: string): void {
    this.noticeText = text;
    this.changes.notify();
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
    }
    this.noticeTimer = setTimeout(() => {
      this.noticeText = "";
      this.changes.notify();
    }, NOTICE_MS);
  }

  /** Stops the notice's timer, and writes a position still waiting. */
  private stopTimers(): void {
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
    }
    if (this.saveTimer !== null) {
      this.save();
    }
  }
}

/** The last part of a path. */
function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
