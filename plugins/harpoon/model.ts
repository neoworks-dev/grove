// The list of marked files without any state: what adding, removing, reordering, cycling and
// renaming do to it. A mark's place in the list is its slot, counted from zero here and from one
// on screen.

/** A marked file and where the cursor was in it, counted from zero. */
export interface Mark {
  /** Absolute path. */
  path: string;
  line: number;
  column: number;
}

/** The slot of the mark for a path, or -1 when it has none. */
export function slotOf(marks: Mark[], path: string): number {
  return marks.findIndex((mark) => mark.path === path);
}

/** The list with the mark at `from` moved to `to`, the ones between shifting by one. */
export function moveMark(marks: Mark[], from: number, to: number): Mark[] {
  if (from < 0 || from >= marks.length || to < 0 || to >= marks.length || from === to) {
    return marks;
  }
  const moved = [...marks];
  const [mark] = moved.splice(from, 1);
  moved.splice(to, 0, mark);
  return moved;
}

/**
 * The slot one step (1 or -1) from `from`, wrapping at both ends and passing over marks `usable`
 * turns down. With `from` -1, the first usable mark going forwards, or the last going backwards.
 * -1 when none is usable.
 */
export function stepSlot(marks: Mark[], from: number, direction: 1 | -1, usable: (mark: Mark) => boolean): number {
  let slot = from;
  if (slot === -1 && direction === -1) {
    slot = marks.length;
  }
  for (let tried = 0; tried < marks.length; tried += 1) {
    slot = (slot + direction + marks.length) % marks.length;
    if (usable(marks[slot])) {
      return slot;
    }
  }
  return -1;
}

/**
 * The list after a file or folder moved from one path to another: marks on it, or inside it,
 * follow. Where two marks end up on one file, the first stays.
 */
export function renameMarks(marks: Mark[], from: string, to: string): Mark[] {
  const renamed: Mark[] = [];
  for (const mark of marks) {
    let path = mark.path;
    if (path === from || path.startsWith(`${from}/`)) {
      path = to + path.slice(from.length);
    }
    if (slotOf(renamed, path) === -1) {
      renamed.push({ ...mark, path });
    }
  }
  return renamed;
}
