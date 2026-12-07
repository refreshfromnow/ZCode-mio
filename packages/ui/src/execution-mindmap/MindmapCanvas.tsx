import {
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Code2,
  FileCode2,
  FolderTree,
  Globe2,
  ListTodo,
  MessageSquareText,
  Network,
  NotebookText,
  Route,
  Target,
  TriangleAlert,
} from "lucide-react";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import { CARD_HEIGHT, CARD_WIDTH, type MapLayout } from "./layout.js";
import { message, type MapNode, type NodeKind } from "./tree.js";
import type { MapViewport } from "./useMapViewport.js";

const icons = {
  root: Network,
  targets: Target,
  domains: FolderTree,
  covered: CheckCheck,
  intents: ListTodo,
  facts: NotebookText,
  gaps: TriangleAlert,
  business: Globe2,
  domain: CircleDot,
  endpoint: Route,
  script: FileCode2,
  parameter: Code2,
  item: MessageSquareText,
} satisfies Record<NodeKind, typeof Network>;

function NodeCard({
  node,
  intl,
  selected,
  expanded,
  searching,
  toggle,
  select,
}: {
  node: MapNode;
  intl: IntlInstance;
  selected: boolean;
  expanded: boolean;
  searching: boolean;
  toggle(id: string): void;
  select(node: MapNode): void;
}) {
  const Icon = icons[node.kind];
  const expandable = Boolean(node.children?.length) && node.kind !== "root";
  const disclosure = expandable && !searching;
  const navigates = !node.domain && expandable;
  const tone =
    node.kind === "root"
      ? "bg-primary text-primary-foreground"
      : selected
        ? "border-ring bg-selected text-foreground"
        : "border-border bg-card text-foreground";
  const iconTone =
    node.kind === "root"
      ? ""
      : node.kind === "gaps"
        ? "text-warning-surface-foreground"
        : node.kind === "covered"
          ? "text-success-surface-foreground"
          : "text-foreground-subtle";
  return (
    <div className={"flex h-full items-center rounded-xl border px-2.5 shadow-xs " + tone}>
      <button
        type="button"
        data-node-id={node.id}
        aria-label={node.label}
        aria-expanded={navigates && disclosure ? expanded : undefined}
        title={[node.label, node.subtitle].filter(Boolean).join("\n")}
        onClick={() => (navigates && disclosure ? toggle(node.id) : select(node))}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-offset-[-3px] focus-visible:outline-2"
      >
        <Icon aria-hidden className={"size-4 shrink-0 " + iconTone} />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 break-words text-ui-base font-semibold leading-tight">
            {node.label}
          </span>
          {node.domain && node.endpointSummary ? (
            <span className="mt-0.5 block text-ui-sm leading-tight text-foreground-subtle">
              <span className="block truncate">{node.endpointSummary}</span>
              <span className="mt-0.5 flex gap-2 whitespace-nowrap">
                <span>HTTP {node.domain.checks.http ? "✓" : "✗"}</span>
                <span>Fuzz {node.domain.checks.parameterBoundary ? "✓" : "✗"}</span>
                <span>API {node.domain.checks.openApi ? "✓" : "✗"}</span>
              </span>
            </span>
          ) : (
            node.subtitle && (
              <span className="mt-0.5 line-clamp-2 text-ui-sm leading-tight text-foreground-subtle">
                {node.subtitle}
              </span>
            )
          )}
        </span>
        {node.count !== undefined && (
          <span className="rounded-md bg-tag px-1.5 text-ui-caption tabular-nums">
            {node.count}
          </span>
        )}
      </button>
      {disclosure && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={message(intl, expanded ? "collapseNode" : "expandNode", { name: node.label })}
          onClick={() => toggle(node.id)}
          className="ml-1 grid size-6 shrink-0 place-items-center rounded-md hover:bg-hover"
        >
          {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
      )}
    </div>
  );
}

export function MindmapCanvas({
  layout,
  viewport,
  intl,
  expanded,
  selectedId,
  searching,
  toggle,
  select,
}: {
  layout: MapLayout;
  viewport: MapViewport;
  intl: IntlInstance;
  expanded: ReadonlySet<string>;
  selectedId?: string;
  searching: boolean;
  toggle(id: string): void;
  select(node: MapNode): void;
}) {
  return (
    <svg
      ref={viewport.setCanvas}
      data-testid="execution-mindmap-canvas"
      role="group"
      aria-label={message(intl, "canvas")}
      tabIndex={0}
      onPointerDown={viewport.onPointerDown}
      onPointerMove={viewport.onPointerMove}
      onLostPointerCapture={viewport.onLostPointerCapture}
      onKeyDown={viewport.onKeyDown}
      className="absolute inset-0 size-full touch-none select-none cursor-grab active:cursor-grabbing"
    >
      <g transform={`translate(${viewport.x},${viewport.y}) scale(${viewport.scale})`}>
        <g aria-hidden fill="none" stroke="var(--color-foreground-subtlest)" strokeWidth={1.5}>
          {layout.edges.map((path) => (
            <path key={path} d={path} />
          ))}
        </g>
        {layout.nodes.map(({ node, x, y }) => (
          <foreignObject key={node.id} x={x} y={y} width={CARD_WIDTH} height={CARD_HEIGHT}>
            <NodeCard
              node={node}
              intl={intl}
              selected={selectedId === node.id}
              expanded={expanded.has(node.id)}
              searching={searching}
              toggle={toggle}
              select={select}
            />
          </foreignObject>
        ))}
      </g>
    </svg>
  );
}
