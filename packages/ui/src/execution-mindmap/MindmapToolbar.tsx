import {
  Crosshair,
  FoldVertical,
  Minus,
  Network,
  Plus,
  Search,
  UnfoldVertical,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type { ExecutionMindmapState } from "./contract.js";
import { assetViews, message, statKeys, type AssetView } from "./tree.js";
import type { MapViewport } from "./useMapViewport.js";

interface ToolbarProps {
  intl: IntlInstance;
  data: ExecutionMindmapState;
  stats: Record<(typeof statKeys)[number], number>;
  view: AssetView;
  setView(value: AssetView): void;
  query: string;
  setQuery(value: string): void;
  expand(): void;
  collapse(): void;
  viewport: MapViewport;
}

export function MindmapToolbar({
  intl,
  data,
  stats,
  view,
  setView,
  query,
  setQuery,
  expand,
  collapse,
  viewport,
}: ToolbarProps) {
  const t = (key: string) => message(intl, key);
  const scope = data.targets.length
    ? data.targets
    : (data.report.localArtifacts ?? []).map((file) => file.path);
  return (
    <header className="relative z-10 flex shrink-0 flex-col gap-2.5 border-b border-border bg-background px-3 py-3 @min-[70rem]/mindmap:flex-row @min-[70rem]/mindmap:items-center">
      <div className="flex min-w-0 items-center gap-2.5 @min-[70rem]/mindmap:max-w-72">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-card">
          <Network className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-ui-lg font-semibold leading-tight">{t("title")}</h2>
          {scope[0] && (
            <p className="truncate text-ui-caption text-foreground-subtle" title={scope.join("\n")}>
              {scope[0]}
            </p>
          )}
        </div>
        <span role="status" className="inline-flex shrink-0 items-center gap-1.5 text-ui-caption">
          <span
            aria-hidden
            className={
              "size-1.5 rounded-full " +
              (data.status === "live"
                ? "bg-success"
                : data.status === "partial" || data.status === "error"
                  ? "bg-warning"
                  : "bg-foreground-subtlest")
            }
          />
          {t("status." + data.status)}
        </span>
        {(data.status === "partial" || data.status === "error") && (
          <Button size="sm" variant="outline" onClick={data.retry}>
            {t("retry")}
          </Button>
        )}
      </div>
      <dl
        data-testid="execution-mindmap-stats"
        className="flex flex-wrap items-center gap-1 @min-[70rem]/mindmap:flex-1"
      >
        {statKeys.map((key) => (
          <div
            key={key}
            data-stat={key}
            className={
              "flex items-baseline gap-1.5 rounded-full border border-border px-2 py-0.5 text-ui-caption " +
              (key === "gaps" && stats.gaps
                ? "bg-warning-surface text-warning-surface-foreground"
                : "bg-card")
            }
          >
            <dt>{t("stat." + key)}</dt>
            <dd className="font-semibold tabular-nums">{stats[key]}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-1">
        <div
          role="group"
          aria-label={t("filter.label")}
          className="inline-flex rounded-md border border-border p-0.5"
        >
          {assetViews.map((option) => (
            <button
              key={option}
              type="button"
              data-testid={"execution-mindmap-filter-" + option}
              aria-pressed={view === option}
              onClick={() => setView(option)}
              className={
                "rounded px-2 py-1 text-ui-caption " +
                (view === option
                  ? "bg-selected font-semibold text-foreground"
                  : "text-foreground-subtle hover:bg-hover")
              }
            >
              {t("filter." + option)}
            </button>
          ))}
        </div>
        <label className="flex min-w-28 flex-1 items-center gap-1.5 rounded-md border border-border bg-background px-2 focus-within:border-ring">
          <Search aria-hidden className="size-3.5 shrink-0 text-foreground-subtle" />
          <input
            type="search"
            value={query}
            aria-label={t("search")}
            placeholder={t("search")}
            onChange={(event) => setQuery(event.target.value)}
            className="h-7 min-w-0 flex-1 bg-transparent text-ui-caption outline-none max-sm:text-mobile-input-safe"
          />
        </label>
        <Button
          variant="ghost"
          size="icon-md"
          aria-label={t("expand")}
          title={t("expand")}
          data-testid="execution-mindmap-expand"
          onClick={expand}
        >
          <UnfoldVertical />
        </Button>
        <Button
          variant="ghost"
          size="icon-md"
          aria-label={t("collapse")}
          title={t("collapse")}
          data-testid="execution-mindmap-collapse"
          onClick={collapse}
        >
          <FoldVertical />
        </Button>
        <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />
        <Button
          variant="ghost"
          size="icon-md"
          aria-label={t("zoomOut")}
          title={t("zoomOut")}
          data-testid="execution-mindmap-zoom-out"
          onClick={() => viewport.zoom(0.8)}
        >
          <Minus />
        </Button>
        <output
          data-testid="execution-mindmap-zoom"
          className="min-w-9 text-center text-ui-caption tabular-nums"
        >
          {Math.round(viewport.scale * 100)}%
        </output>
        <Button
          variant="ghost"
          size="icon-md"
          aria-label={t("zoomIn")}
          title={t("zoomIn")}
          data-testid="execution-mindmap-zoom-in"
          onClick={() => viewport.zoom(1.25)}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="icon-md"
          aria-label={t("reset")}
          title={t("reset")}
          data-testid="execution-mindmap-reset"
          onClick={viewport.reset}
        >
          <Crosshair />
        </Button>
      </div>
    </header>
  );
}
