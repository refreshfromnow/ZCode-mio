import { Check, CircleDot, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type { DomainCoverage } from "@zcode/shared/execution-coverage";
import { checks, message, orderedEndpoints, type MapNode } from "./tree.js";

function IntelDetails({ domain, intl }: { domain: DomainCoverage; intl: IntlInstance }) {
  return (
    <section data-testid="mindmap-intel-details">
      <h3 className="mb-2 text-ui-base font-semibold">{message(intl, "intelScripts")}</h3>
      {domain.scripts.length ? (
        <ul className="divide-y divide-border">
          {domain.scripts.map((script) => (
            <li key={script.path} className="space-y-1.5 py-2 text-ui-caption">
              <p className="break-all font-mono">{script.path}</p>
              <dl className="space-y-1.5 text-foreground-subtle">
                {script.parameters.length > 0 && (
                  <div>
                    <dt>{message(intl, "intelParameters")}</dt>
                    <dd className="break-words font-mono">{script.parameters.join(", ")}</dd>
                  </div>
                )}
                {!!script.intelClues?.length && (
                  <div>
                    <dt>{message(intl, "intelKeys")}</dt>
                    <dd className="break-words font-mono">{script.intelClues.join(", ")}</dd>
                  </div>
                )}
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-ui-caption text-foreground-subtle">{message(intl, "noScripts")}</p>
      )}
    </section>
  );
}

function DomainDetails({ domain, intl }: { domain: DomainCoverage; intl: IntlInstance }) {
  const t = (key: string) => message(intl, key);
  const missing = checks.filter((key) => !domain.checks[key]);
  const scripts = domain.scripts.filter((script) => script.unreferencedParameters.length);
  const tested = domain.endpoints.filter((entry) => entry.tested).length;
  return (
    <>
      <section>
        <h3 className="mb-2 text-ui-base font-semibold">{t("checkStatus")}</h3>
        <dl className="divide-y divide-border rounded-lg border border-border px-2.5">
          {checks.map((key) => (
            <div key={key} className="flex items-center justify-between gap-2 py-1.5">
              <dt className="text-ui-caption">{t(key)}</dt>
              <dd
                className={
                  "flex items-center gap-1 text-ui-caption " +
                  (domain.checks[key]
                    ? "text-success-surface-foreground"
                    : "text-warning-surface-foreground")
                }
              >
                {domain.checks[key] ? (
                  <Check aria-hidden className="size-3.5" />
                ) : (
                  <X aria-hidden className="size-3.5" />
                )}
                {t(domain.checks[key] ? "done" : "missing")}
              </dd>
            </div>
          ))}
        </dl>
      </section>
      {(missing.length > 0 || scripts.length > 0) && (
        <section>
          <h3 className="mb-1.5 text-ui-base font-semibold">{t("suggestions")}</h3>
          <ul className="list-disc space-y-1.5 pl-4 text-ui-caption text-foreground-subtle">
            {missing.map((key) => (
              <li key={key}>{t("review." + key)}</li>
            ))}
            {scripts.length > 0 && (
              <li>
                {t("review.parameters")}
                <ul className="mt-1 space-y-1">
                  {scripts.map((script) => (
                    <li key={script.path} className="break-all">
                      <span className="font-mono">{script.path}</span> ·{" "}
                      {script.unreferencedParameters.join(", ")}
                    </li>
                  ))}
                </ul>
              </li>
            )}
          </ul>
        </section>
      )}
      <section>
        <h3 className="mb-1.5 text-ui-base font-semibold">{t("inventory")}</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-ui-caption tabular-nums">
            <thead className="text-foreground-subtle">
              <tr>
                {["domainLabel", "stat.endpoints", "tested", "untested"].map((key) => (
                  <th key={key} className="py-1 pr-2 font-medium">
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="border-y border-border">
                <td className="break-all py-2 pr-2">{domain.hostname}</td>
                <td>{domain.endpoints.length}</td>
                <td>{tested}</td>
                <td>{domain.endpoints.length - tested}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <ul className="mt-2 divide-y divide-border">
          {orderedEndpoints(domain).map((endpoint) => (
            <li
              key={endpoint.method + " " + endpoint.path}
              className="flex items-baseline gap-2 py-1.5 text-ui-caption"
            >
              <span className="shrink-0 font-medium">{endpoint.method}</span>
              <span className="min-w-0 flex-1 break-all font-mono">
                {endpoint.path}
                {endpoint.parameters.length > 0 && (
                  <span className="block text-foreground-subtle">
                    {endpoint.parameters.join(", ")}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-foreground-subtle">
                {t(endpoint.tested ? "tested" : "untested")}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

export function MindmapDetails({
  node,
  intl,
  close,
}: {
  node: MapNode;
  intl: IntlInstance;
  close(): void;
}) {
  const panel = useRef<HTMLElement>(null);
  const title = message(intl, node.kind === "intel-domain" ? "intelDetails" : "details");
  useEffect(() => {
    const opener = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (
        opener instanceof HTMLButtonElement &&
        opener.isConnected &&
        document.activeElement === document.body
      ) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
      aria-label={title}
      data-testid="execution-mindmap-details"
      className="absolute inset-y-0 right-0 z-10 flex w-72 max-w-full flex-col overflow-auto border-l border-border bg-background shadow-md @min-[52rem]/mindmap:static @min-[52rem]/mindmap:shrink-0 @min-[52rem]/mindmap:shadow-none"
    >
      <header className="flex items-center justify-between border-b border-border px-3 py-2">
        <h2 className="text-ui-base font-semibold">{title}</h2>
        <Button variant="ghost" size="icon-md" aria-label={message(intl, "close")} onClick={close}>
          <X />
        </Button>
      </header>
      <div className="flex flex-col gap-5 p-3">
        <div className="flex items-start gap-2">
          <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-subtle" />
          <div className="min-w-0">
            <h3 className="break-words text-ui-lg font-semibold">
              {node.domain?.hostname ?? node.label}
            </h3>
            {!node.domain && node.subtitle && (
              <p className="mt-1 text-ui-caption text-foreground-subtle">{node.subtitle}</p>
            )}
          </div>
        </div>
        {node.domain &&
          (node.kind === "intel-domain" ? (
            <IntelDetails domain={node.domain} intl={intl} />
          ) : (
            <DomainDetails domain={node.domain} intl={intl} />
          ))}
      </div>
    </aside>
  );
}
