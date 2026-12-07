import type { MapNode } from "./tree.js";

export const CARD_WIDTH = 236;
export const CARD_HEIGHT = 74;
const COLUMN_GAP = 42;
const ROW_GAP = 12;

export interface PositionedNode {
  node: MapNode;
  x: number;
  y: number;
}
export interface MapLayout {
  nodes: PositionedNode[];
  edges: string[];
  width: number;
  height: number;
}

export function filterTree(root: MapNode, query: string): MapNode | undefined {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return root;
  const visit = (node: MapNode): MapNode | undefined => {
    if (
      node.id !== "root" &&
      (node.label + " " + (node.subtitle ?? "")).toLocaleLowerCase().includes(needle)
    )
      return node;
    const children = node.children?.flatMap((child) => visit(child) ?? []);
    return children?.length ? { ...node, children } : undefined;
  };
  return visit(root);
}

export function branchIds(root: MapNode): Set<string> {
  const ids = new Set<string>();
  function visit(node: MapNode) {
    if (node.children?.length) {
      ids.add(node.id);
      node.children.forEach(visit);
    }
  }
  visit(root);
  return ids;
}

export function layoutTree(
  root: MapNode | undefined,
  expanded: ReadonlySet<string>,
  searching: boolean,
): MapLayout {
  const nodes: PositionedNode[] = [];
  const edges: string[] = [];
  let leaves = 0;
  let width = 0;
  const visit = (node: MapNode, depth: number): PositionedNode => {
    const x = depth * (CARD_WIDTH + COLUMN_GAP);
    const point = { node, x, y: 0 };
    nodes.push(point);
    width = Math.max(width, x + CARD_WIDTH);
    const children =
      node.id === "root" || searching || expanded.has(node.id) ? node.children : undefined;
    if (children?.length) {
      const positions = children.map((child) => visit(child, depth + 1));
      point.y = (positions[0]!.y + positions[positions.length - 1]!.y) / 2;
      const startX = x + CARD_WIDTH;
      const startY = point.y + CARD_HEIGHT / 2;
      const bend = startX + COLUMN_GAP / 2;
      for (const child of positions) {
        const endY = child.y + CARD_HEIGHT / 2;
        edges.push(`M${startX} ${startY} C${bend} ${startY} ${bend} ${endY} ${child.x} ${endY}`);
      }
    } else point.y = leaves++ * (CARD_HEIGHT + ROW_GAP);
    return point;
  };
  if (root) visit(root, 0);
  return { nodes, edges, width, height: Math.max(0, leaves * (CARD_HEIGHT + ROW_GAP) - ROW_GAP) };
}
