import { CircleDot, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type {
  CoverageArtifact,
  DomainCoverage,
  EndpointCoverage,
  EndpointTestRecord,
  LocalArtifactCoverage,
} from "@zcode/shared/execution-coverage";
import {
  artifactLabel,
  configKeys,
  endpointStatus,
  message,
  orderedEndpoints,
  sourceLabels,
  type MapNode,
} from "./tree.js";

function TestHistory({
  attempts,
  intl,
}: {
  attempts?: EndpointTestRecord[];
  intl: IntlInstance;
}) {
  if (!attempts?.length) {
    return (
      <p className="text-ui-caption text-foreground-subtle">{message(intl, "noTestRecords")}</p>
    );
  }
  return (
    <ul data-testid="mindmap-test-records" className="space-y-2">
      {attempts.map((attempt, index) => {
        const outcome =
          attempt.status !== undefined
            ? `HTTP ${attempt.status}`
            : attempt.error ??
              message(intl, attempt.completed ? "tested" : "untested");
        return (
          <li
            key={`${index}-${attempt.tool}-${attempt.url}`}
            className="space-y-1.5 rounded-lg border border-border bg-card/60 p-2 text-ui-caption"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">
                {attempt.tool} · {attempt.method}
              </span>
              <span className="rounded bg-tag px-1.5 py-0.5 font-mono text-ui-sm tabular-nums">
                {outcome}
              </span>
            </div>
            <p className="break-all font-mono text-foreground">{attempt.url}</p>
            {attempt.command && (
              <div>
                <p className="text-ui-sm text-foreground-subtle">{message(intl, "command")}</p>
                <pre className="mt-0.5 overflow-x-auto whitespace-pre-wrap break-all rounded bg-background p-1.5 font-mono text-ui-sm">
                  {attempt.command}
                </pre>
              </div>
            )}
            {attempt.body && (
              <div>
                <p className="text-ui-sm text-foreground-subtle">{message(intl, "requestBody")}</p>
                <pre className="mt-0.5 overflow-x-auto whitespace-pre-wrap break-all rounded bg-background p-1.5 font-mono text-ui-sm">
                  {attempt.body}
                </pre>
              </div>
            )}
            {attempt.responsePreview && (
              <div>
                <p className="text-ui-sm text-foreground-subtle">
                  {message(intl, "responsePreview")}
                </p>
                <p className="mt-0.5 break-all font-mono text-ui-sm text-foreground-subtle">
                  {attempt.responsePreview}
                </p>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function RouteList({
  routes,
  intl,
  status,
}: {
  routes: EndpointCoverage[];
  intl: IntlInstance;
  status?: boolean;
}) {
  return (
    <ul className="divide-y divide-border">
      {routes.map((route) => {
        const attempts = route.attempts;
        return (
          <li key={route.method + " " + route.path} className="space-y-1.5 py-1.5 text-ui-caption">
            <div className="flex items-baseline gap-2">
              <span className="shrink-0 font-medium">{route.method}</span>
              <span className="min-w-0 flex-1 break-all font-mono">
                {route.path}
                <span className="block text-foreground-subtle">
                  {[sourceLabels(intl, route.sources), route.parameters.join(", ")]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              {status && (
                <span className="shrink-0 text-foreground-subtle">
                  {message(intl, endpointStatus(route))}
                </span>
              )}
            </div>
            {!!attempts?.length && (
              <details className="pl-1">
                <summary className="cursor-pointer select-none text-ui-sm text-foreground-subtle hover:text-foreground">
                  {message(intl, "testRecords")} ·{" "}
                  {message(intl, "attemptCount", { count: attempts.length })}
                </summary>
                <div className="mt-1.5">
                  <TestHistory attempts={attempts} intl={intl} />
                </div>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ArtifactList({
  artifacts,
  intl,
  showPending = false,
}: {
  artifacts: (CoverageArtifact | LocalArtifactCoverage)[];
  intl: IntlInstance;
  showPending?: boolean;
}) {
  return (
    <section data-testid="mindmap-intel-details">
      <h3 className="mb-2 text-ui-base font-semibold">{message(intl, "intelScripts")}</h3>
      {artifacts.length ? (
        <ul className="divide-y divide-border">
          {artifacts.map((file) => {
            const source = artifactLabel(intl, file);
            const fields = [
              ["intelParameters", file.parameters] as const,
              ["intelKeys", configKeys(file)] as const,
              ["unreferenced", showPending ? file.unreferencedParameters : []] as const,
            ];
            return (
              <li key={file.path} className="space-y-1.5 py-2 text-ui-caption">
                <p className="break-all font-mono">{file.path}</p>
                {source && <p className="text-foreground-subtle">{source}</p>}
                <dl className="space-y-1.5 text-foreground-subtle">
                  {fields
                    .filter(([, values]) => values.length)
                    .map(([key, values]) => (
                      <div key={key}>
                        <dt>{message(intl, key)}</dt>
                        <dd className="break-words font-mono">{values.join(", ")}</dd>
                      </div>
                    ))}
                </dl>
                {"endpoints" in file && (
                  <RouteList routes={file.endpoints} intl={intl} status={!file.hostname} />
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-ui-caption text-foreground-subtle">{message(intl, "noScripts")}</p>
      )}
    </section>
  );
}

function DomainDetails({ domain, intl }: { domain: DomainCoverage; intl: IntlInstance }) {
  const routes = orderedEndpoints(domain);
  const pending = routes.filter((entry) => endpointStatus(entry) === "untested").length;
  const verified = routes.filter((entry) => entry.tested).length;
  const counts = [
    ["stat.endpoints", routes.length],
    ["tested", verified],
    ["untested", pending],
    ["skipped", routes.length - pending - verified],
  ] as const;
  return (
    <>
      <section>
        <h3 className="mb-2 text-ui-base font-semibold">{message(intl, "verificationStats")}</h3>
        <table className="w-full text-left text-ui-caption tabular-nums">
          <thead className="text-foreground-subtle">
            <tr>
              {counts.map(([key]) => (
                <th key={key} scope="col" className="py-1 pr-2 font-medium">
                  {message(intl, key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="border-y border-border">
              {counts.map(([key, count]) => (
                <td key={key} className="py-2 pr-2">
                  {count}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </section>
      <ArtifactList artifacts={domain.scripts} intl={intl} showPending />
      <section>
        <h3 className="mb-1.5 text-ui-base font-semibold">{message(intl, "inventory")}</h3>
        <RouteList routes={routes} intl={intl} status />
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
  const title = message(
    intl,
    node.kind === "intel-domain" || node.artifact ? "intelDetails" : "details",
  );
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
        {node.endpoint && (
          <section>
            <h3 className="mb-2 text-ui-base font-semibold">{message(intl, "testRecords")}</h3>
            <TestHistory attempts={node.endpoint.attempts} intl={intl} />
          </section>
        )}
        {node.artifact && <ArtifactList artifacts={[node.artifact]} intl={intl} />}
        {node.domain &&
          (node.kind === "intel-domain" ? (
            <ArtifactList artifacts={node.domain.scripts} intl={intl} />
          ) : (
            <DomainDetails domain={node.domain} intl={intl} />
          ))}
      </div>
    </aside>
  );
}
