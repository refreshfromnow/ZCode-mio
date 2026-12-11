import { useMemo, useState } from "react";
import { ArrowLeft, ChevronDown, Download, Square, Trash2 } from "lucide-react";
import {
  BUSINESS_LOGIC_SECTIONS,
  type BusinessModelEvent,
  type BusinessModelExportFormat,
  type BusinessModelRecord,
  type CodeLocation,
} from "@zcode/shared/business-modeling";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { BusinessLogicPane } from "./BusinessLogicPane.js";
import { BusinessModelEntitiesPane } from "./BusinessModelEntitiesPane.js";
import {
  ModelStatusBadge,
  useBusinessModelingText,
  useModelDateFormat,
} from "./BusinessModelPresentation.js";
import { BusinessModelTimelinePane } from "./BusinessModelTimelinePane.js";
import { CodeLocationContext } from "./CodeLocationView.js";
import { CodePreviewDrawer } from "./CodePreviewDrawer.js";
import { OpenApiViewer } from "./OpenApiViewer.js";
import { SourceMappingPane } from "./SourceMappingPane.js";
import { businessModelCodeRoot } from "./codeLocationPresentation.js";
import type { BusinessModelWorkspace } from "./contract.js";
import { getOpenApiOverview, openApiObject } from "./openApiPresentation.js";

const exportFormats = [
  "json",
  "yaml",
  "record",
  "markdown",
] as const satisfies readonly BusinessModelExportFormat[];

export function BusinessModelDetail({
  record,
  events,
  workspace,
  pending,
  onBack,
  onEnd,
  onDelete,
  onExport,
  onOpenFileLink,
}: {
  record: BusinessModelRecord;
  events: readonly BusinessModelEvent[];
  workspace: BusinessModelWorkspace;
  pending: boolean;
  onBack(): void;
  onEnd(): void;
  onDelete(): void;
  onExport(format: BusinessModelExportFormat): void;
  onOpenFileLink(location: CodeLocation): void;
}) {
  const { t, locale } = useBusinessModelingText();
  const dateFormat = useModelDateFormat();
  const [picked, setPicked] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    location: CodeLocation;
    trigger: HTMLButtonElement;
  } | null>(null);
  const root = useMemo(() => businessModelCodeRoot(record), [record]);
  const overview = useMemo(() => getOpenApiOverview(record.openapi), [record.openapi]);
  const locations = useMemo(
    () => ({
      root,
      open: (location: CodeLocation, trigger: HTMLButtonElement) =>
        setPreview({ location, trigger }),
    }),
    [root],
  );

  const tabs = [
    {
      value: "document",
      visible:
        record.pathCount > 0 ||
        Boolean(overview.description || overview.servers.length) ||
        Boolean(Object.keys(openApiObject(record.openapi.components) ?? {}).length),
    },
    { value: "entities", visible: record.entities.length > 0 },
    { value: "source", visible: record.apis.length > 0 },
    {
      value: "logic",
      visible: BUSINESS_LOGIC_SECTIONS.some((section) => record.logic[section].length > 0),
    },
    { value: "timeline", visible: true },
  ].filter((tab) => tab.visible);
  const tab = tabs.some(({ value }) => value === picked) ? picked! : tabs[0]!.value;
  const metadata = [
    { label: t("status"), value: <ModelStatusBadge status={record.status} /> },
    { label: t("session"), value: record.sessionTitle || record.sessionId },
    { label: t("target"), value: record.target || "—" },
    { label: t("sourceScope"), value: record.source || "—" },
    { label: t("submissions"), value: record.submissions.toLocaleString(locale) },
    {
      label: t("updatedAt"),
      value: (
        <time dateTime={record.updatedAt}>{dateFormat.format(new Date(record.updatedAt))}</time>
      ),
    },
  ];

  return (
    <section className="min-w-0 space-y-4" data-testid="business-model-detail">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t("backToList")}
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="sm" disabled={pending}>
                  <Download className="size-4" aria-hidden="true" />
                  {t("export")}
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {exportFormats.map((format) => (
                  <DropdownMenuItem key={format} onSelect={() => onExport(format)}>
                    {t(`format.${format}`)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {record.status === "modeling" && (
              <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onEnd}>
                <Square className="size-3.5" aria-hidden="true" />
                {t("markEnded")}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive"
              disabled={pending}
              onClick={onDelete}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {t("delete")}
            </Button>
          </div>
        </div>
        <h2 className="break-words text-ui-xl font-semibold">{record.title}</h2>
        <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-3 xl:flex xl:flex-wrap xl:gap-x-8">
          {metadata.map(({ label, value }) => (
            <div key={label} className="min-w-0 space-y-1">
              <dt className="text-ui-xs text-foreground-subtle">{label}</dt>
              <dd className="break-all text-ui-sm">{value}</dd>
            </div>
          ))}
        </dl>
        {record.error && (
          <p className="whitespace-pre-wrap break-words rounded-lg bg-destructive-surface px-3 py-2 text-ui-sm text-destructive-surface-foreground">
            {record.error}
          </p>
        )}
      </header>

      <CodeLocationContext.Provider value={locations}>
        <Tabs value={tab} onValueChange={setPicked} className="min-w-0 gap-4">
          <div className="overflow-x-auto border-b border-border pb-1">
            <TabsList variant="line" aria-label={t("recordSections")}>
              {tabs.map(({ value }) => (
                <TabsTrigger key={value} value={value} className="px-2.5">
                  {t(`tab.${value}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {tabs.map(({ value }) => (
            <TabsContent key={value} value={value} className="min-w-0">
              {value === "document" ? (
                <OpenApiViewer
                  document={record.openapi}
                  recordTitle={record.title}
                  overview={overview}
                />
              ) : value === "entities" ? (
                <BusinessModelEntitiesPane entities={record.entities} />
              ) : value === "source" ? (
                <SourceMappingPane apis={record.apis} />
              ) : value === "logic" ? (
                <BusinessLogicPane logic={record.logic} />
              ) : (
                <BusinessModelTimelinePane events={events} />
              )}
            </TabsContent>
          ))}
        </Tabs>
        {preview && (
          <CodePreviewDrawer
            workspace={workspace}
            location={preview.location}
            focusTarget={preview.trigger}
            onOpenFileLink={onOpenFileLink}
            onClose={() => setPreview(null)}
          />
        )}
      </CodeLocationContext.Provider>
    </section>
  );
}
