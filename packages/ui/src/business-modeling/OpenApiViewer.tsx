import { useMemo, useState } from "react";
import { Braces, ChevronRight, Search } from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion.js";
import { Badge } from "@/components/ui/badge.js";
import { Input } from "@/components/ui/input.js";
import {
  MethodBadge,
  ModelEmpty,
  ModelFilterSelect,
  useBusinessModelingText,
} from "./BusinessModelPresentation.js";
import {
  expandOpenApiRefs,
  filterOpenApiOperations,
  getOpenApiOperations,
  getOpenApiOverview,
  openApiObject,
  type OpenApiOperation,
} from "./openApiPresentation.js";

function SchemaValue({
  name,
  value,
  depth = 0,
}: {
  name?: string;
  value: unknown;
  depth?: number;
}) {
  const entries = value && typeof value === "object" ? Object.entries(value) : null;
  if (entries && entries.length > 0) {
    const type = openApiObject(value)?.type;
    return (
      <details open={depth < 2} className="group/schema min-w-0">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded py-0.5 hover:bg-surface-hover">
          <ChevronRight
            className="size-3 shrink-0 text-foreground-subtle group-open/schema:rotate-90"
            aria-hidden="true"
          />
          {name !== undefined && <span className="min-w-0 break-all font-medium">{name}</span>}
          <span className="text-foreground-subtle">
            {typeof type === "string" ? type : Array.isArray(value) ? `[${entries.length}]` : "{…}"}
          </span>
        </summary>
        <div className="ml-1.5 space-y-0.5 border-l border-border pl-3">
          {entries.map(([key, child]) => (
            <SchemaValue key={key} name={key} value={child} depth={depth + 1} />
          ))}
        </div>
      </details>
    );
  }
  const text = value === undefined ? "" : JSON.stringify(value);
  return (
    <div className="flex min-w-0 flex-wrap gap-x-2 py-0.5 pl-4">
      {name !== undefined && <span className="break-all font-medium">{name}</span>}
      <span className="break-all text-foreground-subtle">{text}</span>
    </div>
  );
}

function OpenApiSection({
  label,
  document,
  value,
  expanded = false,
}: {
  label: string;
  document: Record<string, unknown>;
  value: unknown;
  expanded?: boolean;
}) {
  const display = useMemo(
    () => (expanded ? value : expandOpenApiRefs(document, value)),
    [document, expanded, value],
  );
  return (
    <section className="min-w-0 rounded-lg border border-border">
      <h3 className="border-b border-border bg-surface px-3 py-2 text-ui-sm font-medium">
        {label}
      </h3>
      <div className="px-3 py-2 font-mono text-ui-sm">
        <SchemaValue value={display} />
      </div>
    </section>
  );
}

function OperationDetails({
  document,
  item,
}: {
  document: Record<string, unknown>;
  item: OpenApiOperation;
}) {
  const { t } = useBusinessModelingText();
  const operation = item.operation;
  const parameters = useMemo(() => {
    const resolved = expandOpenApiRefs(document, [
      ...item.pathParameters,
      ...(Array.isArray(operation.parameters) ? operation.parameters : []),
    ]);
    if (!Array.isArray(resolved)) return [];
    const unique = new Map<string | number, unknown>();
    resolved.forEach((parameter, index) => {
      const object = openApiObject(parameter);
      const key =
        typeof object?.name === "string" && typeof object.in === "string"
          ? JSON.stringify([object.in, object.name])
          : index;
      unique.set(key, parameter);
    });
    return [...unique.values()];
  }, [document, item.pathParameters, operation.parameters]);

  return (
    <div className="space-y-3 px-3 pb-3">
      {item.description && (
        <p className="whitespace-pre-wrap break-words text-ui-sm text-foreground-subtle">
          {item.description}
        </p>
      )}
      {item.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {[...new Set(item.tags)].map((tag) => (
            <Badge key={tag} variant="outline">
              {tag}
            </Badge>
          ))}
        </div>
      )}
      {parameters.length > 0 && (
        <OpenApiSection label={t("parameters")} document={document} value={parameters} expanded />
      )}
      {typeof operation.$ref === "string" && (
        <code className="break-all text-ui-sm text-foreground-subtle">{operation.$ref}</code>
      )}
      {operation.requestBody !== undefined && (
        <OpenApiSection
          label={t("requestBody")}
          document={document}
          value={operation.requestBody}
        />
      )}
      {operation.responses !== undefined && (
        <OpenApiSection label={t("responses")} document={document} value={operation.responses} />
      )}
      {operation.schema !== undefined && (
        <OpenApiSection label={t("schema")} document={document} value={operation.schema} />
      )}
    </div>
  );
}

export function OpenApiViewer({
  document,
  recordTitle,
  overview = getOpenApiOverview(document),
}: {
  document: Record<string, unknown>;
  recordTitle?: string;
  overview?: ReturnType<typeof getOpenApiOverview>;
}) {
  const { t } = useBusinessModelingText();
  const [search, setSearch] = useState("");
  const [path, setPath] = useState("");
  const [tag, setTag] = useState("");
  const operations = useMemo(() => getOpenApiOperations(document), [document]);
  const visible = useMemo(
    () => filterOpenApiOperations(operations, { search, path, tag }),
    [operations, path, search, tag],
  );
  const paths = [...new Set(operations.map((item) => item.path))].sort();
  const tags = [...new Set(operations.flatMap((item) => item.tags).filter(Boolean))].sort();
  const version = typeof document.openapi === "string" ? document.openapi : null;
  const components = openApiObject(document.components);
  const title = overview.title !== recordTitle || overview.version ? overview.title : undefined;

  return (
    <div className="space-y-4">
      {Boolean(overview.description || overview.servers.length) && (
        <section className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-4 text-foreground">
          {(title || overview.version) && (
            <div className="flex flex-wrap items-center gap-2">
              {title && <h3 className="min-w-0 break-words text-ui-lg font-medium">{title}</h3>}
              {overview.version && (
                <Badge variant="outline" className="h-auto max-w-full whitespace-normal break-all">
                  {t("apiVersion", { version: overview.version })}
                </Badge>
              )}
            </div>
          )}
          {overview.description && (
            <p className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-ui-sm text-foreground-subtle">
              {overview.description}
            </p>
          )}
          {overview.servers.length > 0 && (
            <div className="space-y-1">
              <h4 className="text-ui-sm font-medium">{t("servers")}</h4>
              <ul className="space-y-1 text-ui-sm">
                {overview.servers.map((server, index) => (
                  <li key={index} className="flex flex-wrap items-baseline gap-x-2">
                    <code className="min-w-0 break-all font-mono">{server.url}</code>
                    {server.description && (
                      <span className="min-w-0 break-words text-foreground-subtle">
                        {server.description}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-44 flex-1 sm:max-w-80">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-foreground-subtle"
            aria-hidden="true"
          />
          <Input
            aria-label={t("searchOperations")}
            placeholder={t("searchOperations")}
            className="h-8 pl-8"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </div>
        <ModelFilterSelect
          label={t("path")}
          allLabel={t("allPaths")}
          value={path}
          onChange={setPath}
          options={paths.map((value) => ({ value, label: value }))}
        />
        <ModelFilterSelect
          label={t("tag")}
          allLabel={t("allTags")}
          value={tag}
          onChange={setTag}
          options={tags.map((value) => ({ value, label: value }))}
        />
        {version && (
          <Badge variant="outline" className="font-mono">
            OpenAPI {version}
          </Badge>
        )}
      </div>
      {visible.length === 0 ? (
        <ModelEmpty>{t("noOperations")}</ModelEmpty>
      ) : (
        <Accordion type="single" collapsible className="space-y-2 border-0">
          {visible.map((item) => {
            const key = `${item.method} ${item.path}`;
            return (
              <AccordionItem
                key={key}
                value={key}
                className="rounded-lg border border-border bg-card"
              >
                <AccordionTrigger
                  className="px-3 py-2.5 hover:bg-surface-hover hover:no-underline"
                  aria-label={item.summary ? `${key} · ${item.summary}` : key}
                >
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-left">
                    <MethodBadge method={item.method} />
                    <span className="min-w-0 break-all font-mono text-ui-sm text-foreground">
                      {item.path}
                    </span>
                    {item.summary && (
                      <span className="min-w-0 break-words text-ui-sm text-foreground-subtle">
                        {item.summary}
                      </span>
                    )}
                    {item.fromSource && (
                      <Badge variant="outline" className="border-brand/30 bg-accent">
                        {t("fromSource")}
                      </Badge>
                    )}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="pb-0">
                  <OperationDetails document={document} item={item} />
                </AccordionContent>
              </AccordionItem>
            );
          })}
        </Accordion>
      )}
      {components && Object.keys(components).length > 0 && (
        <Accordion type="single" collapsible className="border-border bg-card">
          <AccordionItem value="components">
            <AccordionTrigger className="items-center px-3">
              <span className="flex items-center gap-2">
                <Braces className="size-4" aria-hidden="true" />
                {t("components")}
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <OpenApiSection label={t("components")} document={document} value={components} />
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </div>
  );
}
