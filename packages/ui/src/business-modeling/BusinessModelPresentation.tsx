import { useMemo, type ReactNode } from "react";
import type { BusinessModelCounts, BusinessModelStatus } from "@zcode/shared/business-modeling";
import { Badge } from "@/components/ui/badge.js";
import { cn } from "@/components/lib/utils.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export function useBusinessModelingText() {
  const { intl, locale } = useZCodeIntl();
  return {
    intl,
    locale,
    t: (key: string, values?: Record<string, string | number>) =>
      intl.formatMessage({ id: `businessModeling.${key}` }, values),
  };
}

export function useModelDateFormat() {
  const { locale } = useZCodeIntl();
  return useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [locale],
  );
}

export const MODEL_STATUSES = ["modeling", "done", "manual", "failed"] as const;

const statusTones: Record<BusinessModelStatus, string> = {
  modeling: "border-brand/30 bg-accent text-accent-foreground",
  done: "border-transparent bg-success-surface text-success-surface-foreground",
  manual: "border-border bg-surface text-foreground-subtle",
  failed: "border-transparent bg-destructive-surface text-destructive-surface-foreground",
};

export function ModelStatusBadge({ status }: { status: BusinessModelStatus }) {
  const { t } = useBusinessModelingText();
  return (
    <Badge variant="outline" className={statusTones[status]}>
      {t(`status.${status}`)}
    </Badge>
  );
}

const methodTones: Record<string, string> = {
  GET: "text-icon-blue",
  POST: "bg-success-surface text-success-surface-foreground",
  PUT: "text-icon-purple",
  PATCH: "bg-warning-surface text-warning-surface-foreground",
  DELETE: "bg-destructive-surface text-destructive-surface-foreground",
};

export function MethodBadge({ method }: { method: string }) {
  const normalized = method.toUpperCase();
  return (
    <Badge
      variant="outline"
      className={cn("min-w-12 rounded-md font-mono", methodTones[normalized])}
    >
      {normalized}
    </Badge>
  );
}

export function ModelFilterSelect({
  label,
  allLabel,
  options,
  value,
  onChange,
}: {
  label: string;
  allLabel: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  value: string;
  onChange(value: string): void;
}) {
  return (
    <Select
      value={value ? `value:${value}` : "all"}
      onValueChange={(next) => onChange(next === "all" ? "" : next.slice("value:".length))}
    >
      <SelectTrigger size="lg" aria-label={label} className="min-w-28 max-w-64">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-w-[min(28rem,90vw)]">
        <SelectItem value="all">{allLabel}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={`value:${option.value}`}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ModelTable({
  headers,
  children,
  className,
}: {
  headers: readonly string[];
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table
        className={cn(
          "w-full border-collapse text-left text-ui-sm [&_tbody_tr]:border-t [&_tbody_tr]:border-border [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-top",
          className,
        )}
      >
        <thead className="bg-surface text-foreground-subtle">
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function ModelCountSummary({
  counts,
  kind,
}: {
  counts: Partial<BusinessModelCounts>;
  kind: "interfaces" | "source";
}) {
  const { t } = useBusinessModelingText();
  return (
    <span className="tabular-nums">
      {kind === "interfaces"
        ? t("interfaceCounts", {
            paths: counts.pathCount ?? 0,
            operations: counts.operationCount ?? 0,
            entities: counts.entityCount ?? 0,
          })
        : t("sourceCounts", {
            apis: counts.apiCount ?? 0,
            machines: counts.stateMachineCount ?? 0,
            rules: counts.ruleCount ?? 0,
          })}
    </span>
  );
}

export function ModelEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-32 items-center justify-center rounded-lg border border-dashed border-border px-4 py-8 text-center text-ui-base text-foreground-subtle">
      {children}
    </div>
  );
}
