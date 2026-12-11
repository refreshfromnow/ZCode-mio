import { useMemo, useState, type ReactNode } from "react";
import { Search, TriangleAlert } from "lucide-react";
import {
  apiMappingKey,
  type ApiSourceMapping,
  type CodeLocation,
} from "@zcode/shared/business-modeling";
import { Badge } from "@/components/ui/badge.js";
import { cn } from "@/components/lib/utils.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { CodeLocationView } from "./CodeLocationView.js";
import {
  MethodBadge,
  ModelEmpty,
  ModelFilterSelect,
  useBusinessModelingText,
} from "./BusinessModelPresentation.js";
import { filterSourceMappings } from "./sourceMappingFilters.js";

function SourceSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2 border-t border-border pt-3">
      <h4 className="text-ui-base font-medium">{title}</h4>
      {children}
    </section>
  );
}

function SourceRow({
  badge,
  children,
  note,
  location,
}: {
  badge?: ReactNode;
  children?: ReactNode;
  note?: string;
  location: CodeLocation;
}) {
  return (
    <li className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1.5 rounded-md bg-surface px-2.5 py-2 text-ui-sm">
      <div className="flex min-w-0 flex-1 basis-44 flex-wrap items-center gap-x-2 gap-y-1 break-words">
        {badge}
        {children}
        {note && (
          <span className="basis-full whitespace-pre-wrap break-words text-foreground-subtle">
            {note}
          </span>
        )}
      </div>
      <CodeLocationView location={location} />
    </li>
  );
}

function EmptyEntries() {
  const { t } = useBusinessModelingText();
  return <p className="text-ui-sm text-foreground-subtle">{t("unrecorded")}</p>;
}

function MappingDetails({ api }: { api: ApiSourceMapping }) {
  const { t } = useBusinessModelingText();
  return (
    <article className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <MethodBadge method={api.method} />
          <h3 className="min-w-0 break-all font-mono text-ui-lg font-medium">{api.path}</h3>
          {api.module && (
            <Badge variant="outline" className="max-w-full">
              {api.module}
            </Badge>
          )}
        </div>
        {api.summary && (
          <p className="whitespace-pre-wrap break-words text-ui-sm text-foreground-subtle">
            {api.summary}
          </p>
        )}
      </header>
      <SourceSection title={t("handler")}>
        <ul>
          <SourceRow location={api.handler.location}>
            <code className="min-w-0 break-all">{api.handler.name}</code>
          </SourceRow>
        </ul>
      </SourceSection>
      <SourceSection title={t("callChain")}>
        {api.callChain.length === 0 ? (
          <EmptyEntries />
        ) : (
          <ol className="space-y-1.5">
            {api.callChain.map((step, index) => (
              <SourceRow
                key={index}
                location={step.location}
                note={step.note}
                badge={<Badge variant="outline">{t(`layer.${step.layer}`)}</Badge>}
              >
                <code className="min-w-0 break-all">{step.name}</code>
              </SourceRow>
            ))}
          </ol>
        )}
      </SourceSection>
      <SourceSection title={t("dataAccess")}>
        {api.dataAccess.length === 0 ? (
          <EmptyEntries />
        ) : (
          <ul className="space-y-1.5">
            {api.dataAccess.map((access, index) => (
              <SourceRow
                key={index}
                location={access.location}
                badge={
                  <Badge
                    variant="outline"
                    className={
                      access.operation === "write"
                        ? "bg-warning-surface text-warning-surface-foreground"
                        : "text-icon-blue"
                    }
                  >
                    {t(`access.${access.operation}`)}
                  </Badge>
                }
              >
                <code className="min-w-0 break-all">{access.table}</code>
                {Boolean(access.columns?.length) && (
                  <span className="min-w-0 break-words font-mono text-foreground-subtle">
                    {access.columns?.join(", ")}
                  </span>
                )}
                {access.via && (
                  <span className="min-w-0 break-words text-foreground-subtle">
                    {t("via", { name: access.via })}
                  </span>
                )}
              </SourceRow>
            ))}
          </ul>
        )}
      </SourceSection>
      <SourceSection title={t("authChecks")}>
        {api.authChecks.length === 0 ? (
          <div className="flex items-start gap-2 rounded-lg bg-warning-surface px-3 py-2.5 text-ui-sm text-warning-surface-foreground">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-medium">{t("missingAuth")}</p>
              <p>{t("missingAuthDetail")}</p>
            </div>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {api.authChecks.map((check, index) => (
              <SourceRow
                key={index}
                location={check.location}
                note={check.note}
                badge={<Badge variant="outline">{t(`auth.${check.kind}`)}</Badge>}
              />
            ))}
          </ul>
        )}
      </SourceSection>
      <SourceSection title={t("externalCalls")}>
        {api.externalCalls.length === 0 ? (
          <EmptyEntries />
        ) : (
          <ul className="space-y-1.5">
            {api.externalCalls.map((call, index) => (
              <SourceRow
                key={index}
                location={call.location}
                note={call.note}
                badge={<Badge variant="outline">{t(`external.${call.kind}`)}</Badge>}
              >
                <code className="min-w-0 break-all">{call.target}</code>
              </SourceRow>
            ))}
          </ul>
        )}
      </SourceSection>
      <SourceSection title={t("confidence")}>
        <Badge
          variant="outline"
          className={cn(
            api.confidence === "inferred" && "bg-warning-surface text-warning-surface-foreground",
          )}
        >
          {api.confidence ? t(`confidence.${api.confidence}`) : t("unrecorded")}
        </Badge>
      </SourceSection>
      {api.notes && (
        <SourceSection title={t("notes")}>
          <p className="whitespace-pre-wrap break-words text-ui-sm">{api.notes}</p>
        </SourceSection>
      )}
    </article>
  );
}

export function SourceMappingPane({ apis }: { apis: readonly ApiSourceMapping[] }) {
  const { t } = useBusinessModelingText();
  const [search, setSearch] = useState("");
  const [module, setModule] = useState("");
  const [missingAuthOnly, setMissingAuthOnly] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const modules = [...new Set(apis.flatMap((api) => (api.module ? [api.module] : [])))].sort();
  const filtered = useMemo(
    () => filterSourceMappings(apis, { search, module, missingAuthOnly }),
    [apis, missingAuthOnly, module, search],
  );
  const active = filtered.find((api) => apiMappingKey(api) === selected) ?? filtered[0];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-44 flex-1 sm:max-w-80">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-foreground-subtle"
            aria-hidden="true"
          />
          <Input
            aria-label={t("searchMappings")}
            placeholder={t("searchMappings")}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            className="h-8 pl-8"
          />
        </div>
        <ModelFilterSelect
          label={t("module")}
          allLabel={t("allModules")}
          options={modules.map((value) => ({ value, label: value }))}
          value={module}
          onChange={setModule}
        />
        <label className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-ui-sm">
          <Switch checked={missingAuthOnly} onCheckedChange={setMissingAuthOnly} />
          {t("onlyMissingAuth")}
        </label>
      </div>
      {!active ? (
        <ModelEmpty>{t("noMappings")}</ModelEmpty>
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(15rem,1fr)_minmax(0,2.3fr)]">
          <ul className="max-h-72 space-y-1 overflow-auto rounded-xl border border-border bg-card p-1.5 lg:max-h-[70vh]">
            {filtered.map((api) => {
              const key = apiMappingKey(api);
              const isActive = active === api;
              const missingAuth = api.authChecks.length === 0;
              return (
                <li key={key}>
                  <button
                    type="button"
                    aria-pressed={isActive}
                    title={`${api.method} ${api.path}`}
                    onClick={() => setSelected(key)}
                    className={cn(
                      "grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-transparent px-2 py-2 text-left focus-visible:outline-ring",
                      isActive
                        ? "border-border bg-accent text-accent-foreground"
                        : "hover:bg-surface-hover",
                    )}
                  >
                    <MethodBadge method={api.method} />
                    <span className="min-w-0 truncate font-mono text-ui-sm">{api.path}</span>
                    {missingAuth && (
                      <span className="text-warning" title={t("missingAuth")}>
                        <TriangleAlert className="size-4" aria-label={t("missingAuth")} />
                      </span>
                    )}
                    {(api.module || api.summary) && (
                      <span className="col-start-2 col-end-4 truncate text-ui-xs text-foreground-subtle">
                        {api.module || api.summary}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          <MappingDetails api={active} />
        </div>
      )}
    </div>
  );
}
