// Which pane lies on one side of another, as vim's Ctrl-W h/j/k/l finds the window there. The layout
// is laid out in a unit square from the split shares, which is close enough to the drawn sizes to
// tell which pane is beside which.

import { leaves, type LayoutNode } from "./layoutTree";

/** A side to move the focus to. */
export type PaneDirection = "left" | "down" | "up" | "right";

/** Where a pane sits, as fractions of the whole layout. */
interface PaneRect {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How far apart two edges may be and still count as touching, for rounding in the shares. */
const EDGE_TOLERANCE = 1e-6;

/** Lays every pane of the tree out in the unit square, by the shares of the splits it is in. */
export function paneRects(root: LayoutNode): PaneRect[] {
  const rects: PaneRect[] = [];
  placeNode(root, { id: root.id, left: 0, top: 0, right: 1, bottom: 1 }, rects);
  return rects;
}

/** Places a node in its rectangle, and its children in theirs. */
function placeNode(node: LayoutNode, rect: PaneRect, into: PaneRect[]): void {
  if (node.kind === "leaf") {
    into.push({ ...rect, id: node.id });
    return;
  }
  const total = node.sizes.reduce((sum, size) => sum + size, 0);
  let start = 0;
  node.children.forEach((child, index) => {
    const share = shareOf(node.sizes[index], total, node.children.length);
    const end = start + share;
    if (node.direction === "row") {
      const width = rect.right - rect.left;
      placeNode(child, { ...rect, left: rect.left + start * width, right: rect.left + end * width }, into);
    } else {
      const height = rect.bottom - rect.top;
      placeNode(child, { ...rect, top: rect.top + start * height, bottom: rect.top + end * height }, into);
    }
    start = end;
  });
}

/** A child's share of its split, or an even share when the sizes add up to nothing. */
function shareOf(size: number, total: number, count: number): number {
  if (total <= 0) {
    return 1 / count;
  }
  return size / total;
}

/**
 * The pane next to a pane on one side, or null at the edge of the layout. Of the panes touching
 * that side, it is the one beside the middle of the pane, else the one sharing most of its edge.
 */
export function neighbourOf(root: LayoutNode, leafId: string, direction: PaneDirection): string | null {
  if (leaves(root).length < 2) {
    return null;
  }
  const rects = paneRects(root);
  const from = rects.find((rect) => rect.id === leafId);
  if (from === undefined) {
    return null;
  }
  let best: { id: string; score: number } | null = null;
  for (const candidate of rects) {
    if (candidate.id === leafId || !touches(from, candidate, direction)) {
      continue;
    }
    const score = overlapScore(from, candidate, direction);
    if (score > 0 && (best === null || score > best.score)) {
      best = { id: candidate.id, score };
    }
  }
  if (best === null) {
    return null;
  }
  return best.id;
}

/** Whether a pane's near edge lies against the given side of another. */
function touches(from: PaneRect, candidate: PaneRect, direction: PaneDirection): boolean {
  if (direction === "left") {
    return Math.abs(candidate.right - from.left) < EDGE_TOLERANCE;
  }
  if (direction === "right") {
    return Math.abs(candidate.left - from.right) < EDGE_TOLERANCE;
  }
  if (direction === "up") {
    return Math.abs(candidate.bottom - from.top) < EDGE_TOLERANCE;
  }
  return Math.abs(candidate.top - from.bottom) < EDGE_TOLERANCE;
}

/** How much of the shared edge two panes have, with a bonus when the candidate is beside the middle of `from`. */
function overlapScore(from: PaneRect, candidate: PaneRect, direction: PaneDirection): number {
  const horizontal = direction === "left" || direction === "right";
  let fromStart = from.left;
  let fromEnd = from.right;
  let candidateStart = candidate.left;
  let candidateEnd = candidate.right;
  if (horizontal) {
    fromStart = from.top;
    fromEnd = from.bottom;
    candidateStart = candidate.top;
    candidateEnd = candidate.bottom;
  }
  const overlap = Math.min(fromEnd, candidateEnd) - Math.max(fromStart, candidateStart);
  if (overlap <= EDGE_TOLERANCE) {
    return 0;
  }
  const middle = (fromStart + fromEnd) / 2;
  if (candidateStart <= middle && middle < candidateEnd) {
    return overlap + 1;
  }
  return overlap;
}
