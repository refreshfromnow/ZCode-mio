import { useMemo, useState } from "react";
import { Network, SearchX } from "lucide-react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { ExecutionMindmapParams } from "./contract.js";
import { MindmapCanvas } from "./MindmapCanvas.js";
import { MindmapDetails } from "./MindmapDetails.js";
import { MindmapToolbar } from "./MindmapToolbar.js";
import { branchIds, filterTree, layoutTree } from "./layout.js";
import { buildMindmap, message, type AssetView } from "./tree.js";
import { useExecutionCoverageMindmap } from "./useExecutionCoverageMindmap.js";
import { useMapViewport } from "./useMapViewport.js";

export function ExecutionMindmapPane(params: ExecutionMindmapParams) {
  const key = JSON.stringify([
    params.remoteSessionId,
    params.workspaceIdentity?.trim() || params.workspacePath,
    params.sessionId,
  ]);
  return <SessionMindmap key={key} {...params} />;
}

function SessionMindmap(params: ExecutionMindmapParams) {
  const { intl } = useZCodeIntl();
  const data = useExecutionCoverageMindmap(params);
  const { report, targets } = data;
  const [view, setView] = useState<AssetView>("all");
  const { tree, stats, defaultExpanded } = useMemo(
    () => buildMindmap({ report, targets }, intl, view),
    [report, targets, intl, view],
  );
  const [query, setQuery] = useState("");
  // 实时消息和历史分页会重建树，展开状态只随用户操作改变。
  const [expanded, setExpanded] = useState(() => defaultExpanded);
  const [selectedId, setSelectedId] = useState<string>();
  const hasData = stats.domains > 0 || stats.intel > 0 || stats.intents > 0 || stats.facts > 0;
  const filtered = useMemo(
    () => (hasData ? filterTree(tree, query) : undefined),
    [query, hasData, tree],
  );
  const searching = Boolean(query.trim());
  const layout = useMemo(
    () => layoutTree(filtered, expanded, searching),
    [filtered, expanded, searching],
  );
  const viewport = useMapViewport(layout);
  const selected = layout.nodes.find(({ node }) => node.id === selectedId)?.node;
  function toggle(id: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function changeQuery(value: string) {
    setQuery(value);
    viewport.reset();
  }
  const empty = data.status === "live" ? "empty" : "status." + data.status;
  return (
    <section
      data-testid="execution-mindmap"
      data-status={data.status}
      aria-label={message(intl, "title")}
      className="@container/mindmap flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
    >
      <MindmapToolbar
        intl={intl}
        data={data}
        stats={stats}
        view={view}
        setView={(next) => {
          if (view === next) return;
          setView(next);
          setQuery("");
          setExpanded(defaultExpanded);
          setSelectedId(undefined);
          viewport.reset();
        }}
        query={query}
        setQuery={changeQuery}
        expand={() => {
          setQuery("");
          setExpanded(branchIds(tree));
          viewport.reset();
        }}
        collapse={() => {
          setQuery("");
          setExpanded(new Set());
          setSelectedId(undefined);
          viewport.reset();
        }}
        viewport={viewport}
      />
      <div className="relative flex min-h-0 flex-1">
        <div
          className="relative min-w-0 flex-1 overflow-hidden bg-background"
          style={{
            backgroundImage: "radial-gradient(circle, var(--color-border) 1px, transparent 1px)",
            backgroundSize: "18px 18px",
          }}
        >
          <MindmapCanvas
            layout={layout}
            viewport={viewport}
            intl={intl}
            expanded={expanded}
            selectedId={selectedId}
            searching={searching}
            toggle={toggle}
            select={(node) => setSelectedId(node.id)}
          />
          {!filtered && (
            <div className="pointer-events-none absolute inset-0 grid place-content-center justify-items-center gap-2 px-5 text-center text-ui-base text-foreground-subtle">
              {hasData ? <SearchX className="size-6" /> : <Network className="size-6" />}
              <p>{message(intl, hasData ? "noMatch" : empty)}</p>
            </div>
          )}
        </div>
        {selected && (
          <MindmapDetails node={selected} intl={intl} close={() => setSelectedId(undefined)} />
        )}
      </div>
    </section>
  );
}
