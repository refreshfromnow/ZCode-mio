import { useState } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import {
  BUSINESS_LOGIC_SECTIONS,
  type BusinessLogicModel,
  type LogicEntity,
  type LogicRule,
  type LogicStateMachine,
} from "@zcode/shared/business-modeling";
import { Badge } from "@/components/ui/badge.js";
import { Input } from "@/components/ui/input.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { CodeLocations } from "./CodeLocationView.js";
import {
  ModelEmpty,
  ModelFilterSelect,
  ModelTable,
  useBusinessModelingText,
} from "./BusinessModelPresentation.js";

function matches(search: string, values: Array<string | undefined>): boolean {
  const needle = search.trim().toLowerCase();
  return !needle || values.some((value) => value?.toLowerCase().includes(needle));
}

function SourceEntities({ items }: { items: readonly LogicEntity[] }) {
  const { t } = useBusinessModelingText();
  const [search, setSearch] = useState("");
  const visible = items.filter((entity) =>
    matches(search, [
      entity.name,
      entity.table,
      entity.owner,
      entity.description,
      ...(entity.fields ?? []).flatMap((field) => [field.name, field.meaning]),
    ]),
  );

  return (
    <div className="space-y-3">
      <Input
        className="h-8 max-w-sm"
        aria-label={t("searchEntities")}
        placeholder={t("searchEntities")}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      {visible.length === 0 ? (
        <ModelEmpty>{t("noLogicMatches")}</ModelEmpty>
      ) : (
        <ModelTable headers={[t("name"), t("table"), t("fields"), t("location")]}>
          {visible.map((entity) => (
            <tr key={entity.name}>
              <td className="min-w-40">
                <div className="space-y-1.5">
                  <div className="break-words font-medium">{entity.name}</div>
                  {entity.owner && (
                    <Badge
                      variant="outline"
                      className="h-auto max-w-full whitespace-normal break-words border-brand/30 bg-accent text-accent-foreground"
                    >
                      {t("owner", { value: entity.owner })}
                    </Badge>
                  )}
                  {entity.description && (
                    <p className="whitespace-pre-wrap break-words text-foreground-subtle">
                      {entity.description}
                    </p>
                  )}
                </div>
              </td>
              <td className="font-mono">{entity.table || "—"}</td>
              <td className="min-w-32">
                {entity.fields?.length ? (
                  <ul className="space-y-1">
                    {entity.fields.map((field) => (
                      <li key={field.name} className="break-words">
                        <code>{field.name}</code>
                        {field.meaning && (
                          <span className="text-foreground-subtle"> · {field.meaning}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  "—"
                )}
              </td>
              <td className="min-w-40">
                <CodeLocations locations={entity.locations} />
              </td>
            </tr>
          ))}
        </ModelTable>
      )}
    </div>
  );
}

function StateMachines({ items }: { items: readonly LogicStateMachine[] }) {
  const { t } = useBusinessModelingText();
  return (
    <div className="space-y-3">
      {items.map((machine) => (
        <details
          key={JSON.stringify([machine.subject, machine.field])}
          open
          className="group/machine min-w-0 rounded-xl border border-border bg-card"
        >
          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3 text-ui-base font-medium">
            <ChevronDown
              className="size-4 text-foreground-subtle group-not-open/machine:-rotate-90"
              aria-hidden="true"
            />
            {machine.subject}
            {machine.field && (
              <code className="text-ui-sm text-foreground-subtle">{machine.field}</code>
            )}
          </summary>
          <div className="space-y-3 px-4 pb-4">
            {machine.description && (
              <p className="whitespace-pre-wrap break-words text-ui-sm text-foreground-subtle">
                {machine.description}
              </p>
            )}
            <CodeLocations locations={machine.locations} />
            <ul className="flex flex-wrap gap-1.5" aria-label={t("states")}>
              {machine.states.map((state) => (
                <li key={state.name}>
                  <Badge
                    variant="outline"
                    className={
                      state.name === machine.initial
                        ? "bg-success-surface text-success-surface-foreground"
                        : ""
                    }
                  >
                    {state.name}
                    {state.name === machine.initial && ` · ${t("initialState")}`}
                    {state.meaning && ` · ${state.meaning}`}
                  </Badge>
                </li>
              ))}
            </ul>
            {machine.transitions.length > 0 && (
              <ModelTable
                headers={[t("transition"), t("trigger"), t("guard"), t("effect"), t("location")]}
              >
                {machine.transitions.map((transition, index) => (
                  <tr key={index}>
                    <td className="min-w-32">
                      <span className="flex flex-wrap items-center gap-1.5">
                        {transition.from}
                        <ArrowRight className="size-3.5" aria-hidden="true" />
                        {transition.to}
                      </span>
                    </td>
                    <td>{transition.trigger || "—"}</td>
                    <td className="min-w-24">
                      {transition.guard?.trim() || (
                        <Badge
                          variant="outline"
                          className="bg-warning-surface text-warning-surface-foreground"
                        >
                          {t("unrecorded")}
                        </Badge>
                      )}
                    </td>
                    <td>{transition.effect || "—"}</td>
                    <td className="min-w-40">
                      <CodeLocations locations={transition.locations} />
                    </td>
                  </tr>
                ))}
              </ModelTable>
            )}
          </div>
        </details>
      ))}
    </div>
  );
}

const ruleKinds = ["precondition", "postcondition", "invariant", "ownership"] as const;

function Rules({ items }: { items: readonly LogicRule[] }) {
  const { t } = useBusinessModelingText();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const visible = items.filter(
    (rule) =>
      (!kind || rule.kind === kind) &&
      matches(search, [rule.id, rule.subject, rule.statement, rule.note, ...(rule.apis ?? [])]),
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Input
          className="h-8 min-w-44 max-w-sm flex-1"
          aria-label={t("searchRules")}
          placeholder={t("searchRules")}
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
        <ModelFilterSelect
          label={t("type")}
          allLabel={t("allTypes")}
          options={ruleKinds.map((value) => ({ value, label: t(`rule.${value}`) }))}
          value={kind}
          onChange={setKind}
        />
      </div>
      {visible.length === 0 ? (
        <ModelEmpty>{t("noLogicMatches")}</ModelEmpty>
      ) : (
        <ModelTable headers={[t("name"), t("type"), t("description"), t("location")]}>
          {visible.map((rule) => (
            <tr key={rule.id}>
              <td className="min-w-28">
                <div className="font-medium">{rule.subject}</div>
                <code className="break-all text-ui-xs text-foreground-subtle">{rule.id}</code>
              </td>
              <td>
                <Badge variant="outline">{t(`rule.${rule.kind}`)}</Badge>
              </td>
              <td className="min-w-40 space-y-1.5 whitespace-pre-wrap break-words">
                <div>{rule.statement}</div>
                {rule.note && <p className="text-foreground-subtle">{rule.note}</p>}
                {Boolean(rule.apis?.length) && (
                  <div className="flex flex-wrap gap-1.5">
                    {rule.apis?.map((api) => (
                      <Badge key={api} variant="outline" className="font-mono">
                        {api}
                      </Badge>
                    ))}
                  </div>
                )}
              </td>
              <td className="min-w-40">
                <CodeLocations locations={rule.locations} />
              </td>
            </tr>
          ))}
        </ModelTable>
      )}
    </div>
  );
}

function Connections({
  logic,
  section,
}: {
  logic: BusinessLogicModel;
  section: "relations" | "apiDependencies";
}) {
  const { t } = useBusinessModelingText();
  const items = logic[section];
  return (
    <ModelTable
      headers={[
        t("from"),
        section === "relations" ? t("relationship") : t("type"),
        t("to"),
        t("description"),
        t("location"),
      ]}
    >
      {items.map((item) => (
        <tr key={JSON.stringify([item.from, item.kind, item.to])}>
          <td className="min-w-28 break-words">{item.from}</td>
          <td>
            <Badge variant="outline">
              {section === "apiDependencies" ? t(`dependency.${item.kind}`) : item.kind}
            </Badge>
          </td>
          <td className="min-w-28 break-words">{item.to}</td>
          <td className="min-w-32 whitespace-pre-wrap break-words">{item.description || "—"}</td>
          <td className="min-w-40">
            <CodeLocations locations={item.locations} />
          </td>
        </tr>
      ))}
    </ModelTable>
  );
}

export function BusinessLogicPane({ logic }: { logic: BusinessLogicModel }) {
  const { t } = useBusinessModelingText();
  const first = BUSINESS_LOGIC_SECTIONS.find((section) => logic[section].length > 0) ?? "entities";
  return (
    <Tabs defaultValue={first} className="min-w-0 gap-3">
      <div className="overflow-x-auto">
        <TabsList aria-label={t("tab.logic")}>
          {BUSINESS_LOGIC_SECTIONS.map((section) => (
            <TabsTrigger key={section} value={section} className="px-2">
              {t(`logic.${section}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {BUSINESS_LOGIC_SECTIONS.map((section) => (
        <TabsContent key={section} value={section} className="min-w-0">
          {logic[section].length === 0 ? (
            <ModelEmpty>{t("emptySection")}</ModelEmpty>
          ) : section === "entities" ? (
            <SourceEntities items={logic.entities} />
          ) : section === "stateMachines" ? (
            <StateMachines items={logic.stateMachines} />
          ) : section === "rules" ? (
            <Rules items={logic.rules} />
          ) : (
            <Connections logic={logic} section={section} />
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}
