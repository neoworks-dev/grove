// Whether the chat follows its end as it grows. The list's own `stickToEnd` lets go whenever the
// host reports it short of the end, which a list that just opened is when its rows come out taller
// than guessed: then it never follows. This decides by what the user did: it follows from the
// start, lets go when they scroll up, and takes hold again when they come back to the end. Only
// the user's own scrolling lets go: a list that moves up because its rows reflowed (a panel opened
// beside it, the window was resized) still follows. Ported from neo-gui (neoworks-harness apps/gui,
// widgets/follow.ts). Plain, so it is tested without a window.

/** How close to the end, in pixels, counts as at it. */
const NEAR_END = 4;
/** How long after the user's wheel or press a scroll is theirs. */
const INPUT_MS = 600;

export class Follow {
  following = true;
  private lastY = 0;
  private lastMaxY = 0;
  private inputAt = Number.NEGATIVE_INFINITY;
  private selfAt = Number.NEGATIVE_INFINITY;

  /**
   * The chat scrolled itself to its end. The list lands where its guessed row heights put it and
   * then settles at the measured ones, moving up with the content as tall: not the user's doing.
   */
  scrolledItself(now: number): void {
    this.selfAt = now;
  }

  /** The user turned the wheel over the list. An upward turn lets go at once. */
  touched(now: number, deltaY = 0): void {
    this.inputAt = now;
    if (deltaY < 0) {
      this.following = false;
    }
  }

  /**
   * A scroll report. Back at the end it follows again. Moved up, it lets go when the user did it:
   * right after their wheel, or with the content as tall as before (the scrollbar dragged); a
   * reflow changes how tall the content is. Content that shrinks moves `y` up too, but to the
   * end, so that still follows.
   */
  scrolled(y: number, maxY: number, now: number): void {
    const moved = y < this.lastY - 1;
    const sameContent = Math.abs(maxY - this.lastMaxY) < 1;
    const touched = now - this.inputAt <= INPUT_MS;
    // Right after the chat scrolled itself, a list settling at its measured heights moves too.
    const settling = now - this.selfAt <= INPUT_MS;
    const byUser = touched || (sameContent && !settling);
    if (maxY - y <= NEAR_END) {
      this.following = true;
    } else if (moved && byUser) {
      this.following = false;
    }
    this.lastY = y;
    this.lastMaxY = maxY;
  }

  /** A fresh start: follow again. */
  reset(): void {
    this.following = true;
    this.lastY = 0;
    this.lastMaxY = 0;
    this.inputAt = Number.NEGATIVE_INFINITY;
    this.selfAt = Number.NEGATIVE_INFINITY;
  }
}
