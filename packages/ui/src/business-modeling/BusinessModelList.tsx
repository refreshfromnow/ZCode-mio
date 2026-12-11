import { useMemo, useState } from "react";
import { Ellipsis, Eye, Search, Square, Trash2 } from "lucide-react";
import { sameBusinessTarget, type BusinessModelSummary } from "@zcode/shared/business-modeling";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import { getBusinessModelTargets } from "./businessModelTargets.js";
import type { BusinessModelScope } from "./contract.js";
import {
  MODEL_STATUSES,
  ModelCountSummary,
  ModelEmpty,
  ModelFilterSelect,
  ModelStatusBadge,
  ModelTable,
  useBusinessModelingText,
  useModelDateFormat,
} from "./BusinessModelPresentation.js";

export function BusinessModelList({
  records,
  sessionId,
  initialScope,
  pending,
  onOpen,
  onEnd,
  onDelete,
}: {
  records: readonly BusinessModelSummary[];
  sessionId: string | null;
  initialScope?: BusinessModelScope;
  pending: boolean;
  onOpen(id: string): void;
  onEnd(id: string): void;
  onDelete(record: BusinessModelSummary): void;
}) {
  const { t } = useBusinessModelingText();
  const dateFormat = useModelDateFormat();
  const [scope, setScope] = useState<BusinessModelScope>(initialScope ?? "all");
  const [target, setTarget] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const currentSessionOnly = scope === "session" && sessionId !== null;
  const targets = useMemo(() => getBusinessModelTargets(records), [records]);
  const selectedTarget = targets.find((item) => sameBusinessTarget(item, target)) ?? "";
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return records.filter(
      (record) =>
        (!currentSessionOnly || record.sessionId === sessionId) &&
        (!selectedTarget || sameBusinessTarget(record.target, selectedTarget)) &&
        (!status || record.status === status) &&
        (!needle ||
          [record.title, record.target, record.source, record.sessionTitle].some((field) =>
            field.toLowerCase().includes(needle),
          )),
    );
  }, [currentSessionOnly, records, search, selectedTarget, sessionId, status]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card p-3">
        <div
          className="inline-flex rounded-lg bg-surface p-0.5"
          role="group"
          aria-label={t("scope")}
        >
          {(sessionId ? (["all", "session"] as const) : (["all"] as const)).map((item) => {
            const selected = currentSessionOnly ? item === "session" : item === "all";
            return (
              <Button
                key={item}
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={selected}
                className={cn("h-7 px-2.5", selected && "bg-card text-foreground shadow-xs")}
                onClick={() => setScope(item)}
              >
                {t(item === "all" ? "scopeAll" : "scopeSession")}
              </Button>
            );
          })}
        </div>
        <ModelFilterSelect
          label={t("target")}
          allLabel={t("allTargets")}
          value={selectedTarget}
          onChange={setTarget}
          options={targets.map((value) => ({ value, label: value }))}
        />
        <ModelFilterSelect
          label={t("status")}
          allLabel={t("allStatuses")}
          value={status}
          onChange={setStatus}
          options={MODEL_STATUSES.map((value) => ({ value, label: t(`status.${value}`) }))}
        />
        <div className="relative min-w-44 flex-1 sm:max-w-sm">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-foreground-subtle"
            aria-hidden="true"
          />
          <Input
            className="h-8 pl-8"
            aria-label={t("searchRecords")}
            placeholder={t("searchRecords")}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </div>
      </div>

      {visible.length === 0 ? (
        <ModelEmpty>{t(records.length ? "noRecordsMatch" : "emptyRecords")}</ModelEmpty>
      ) : (
        <ModelTable
          headers={[
            t("name"),
            t("status"),
            t("scope"),
            t("interfaceStats"),
            t("sourceStats"),
            t("updatedAt"),
            t("actions"),
          ]}
        >
          {visible.map((record) => (
            <tr
              key={record.id}
              data-testid="business-model-record"
              className="hover:bg-surface-hover"
            >
              <td className="min-w-40">
                <button
                  type="button"
                  onClick={() => onOpen(record.id)}
                  className="block max-w-64 break-words text-left text-ui-base font-medium hover:underline focus-visible:outline-ring"
                >
                  {record.title}
                </button>
                <div className="mt-1 flex max-w-64 flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                  {record.sessionTitle && (
                    <span className="min-w-0 break-words">{record.sessionTitle}</span>
                  )}
                  {record.sessionId === sessionId && (
                    <Badge variant="outline">{t("currentSession")}</Badge>
                  )}
                </div>
              </td>
              <td>
                <ModelStatusBadge status={record.status} />
              </td>
              <td className="min-w-36 max-w-64 text-ui-sm">
                {record.target && (
                  <div className="break-all font-mono" title={record.target}>
                    {record.target}
                  </div>
                )}
                {record.source && (
                  <div className="break-all font-mono text-foreground-subtle" title={record.source}>
                    {record.source}
                  </div>
                )}
                {!record.target && !record.source && (
                  <span className="text-foreground-subtle">—</span>
                )}
              </td>
              <td className="min-w-28 text-foreground-subtle">
                <ModelCountSummary counts={record} kind="interfaces" />
              </td>
              <td className="min-w-28 text-foreground-subtle">
                <ModelCountSummary counts={record} kind="source" />
              </td>
              <td className="min-w-28 text-foreground-subtle">
                <time dateTime={record.updatedAt}>
                  {dateFormat.format(new Date(record.updatedAt))}
                </time>
              </td>
              <td className="w-12">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("recordActions", { name: record.title })}
                    >
                      <Ellipsis className="size-4" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onOpen(record.id)}>
                      <Eye aria-hidden="true" />
                      {t("viewRecord")}
                    </DropdownMenuItem>
                    {record.status === "modeling" && (
                      <DropdownMenuItem disabled={pending} onSelect={() => onEnd(record.id)}>
                        <Square aria-hidden="true" />
                        {t("markEnded")}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      disabled={pending}
                      variant="destructive"
                      onSelect={() => onDelete(record)}
                    >
                      <Trash2 aria-hidden="true" />
                      {t("delete")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </td>
            </tr>
          ))}
        </ModelTable>
      )}
    </div>
  );
}
