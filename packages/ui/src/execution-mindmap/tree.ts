import type {
  ArtifactSourceKind,
  CoverageArtifact,
  DomainCoverage,
  EndpointCoverage,
  LocalArtifactCoverage,
} from "@zcode/shared/execution-coverage";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type { MindmapProjection } from "./contract.js";

export type Section = "domains" | "intel" | "intents" | "facts";
export const assetViews = ["all", "gaps", "covered"] as const;
export type AssetView = (typeof assetViews)[number];
export type NodeKind =
  | "root"
  | Section
  | "business"
  | "domain"
  | "intel-domain"
  | "endpoint"
  | "script"
  | "parameter"
  | "clue"
  | "item";

export interface MapNode {
  id: string;
  kind: NodeKind;
  label: string;
  subtitle?: string;
  count?: number;
  domain?: DomainCoverage;
  endpoint?: EndpointCoverage;
  artifact?: CoverageArtifact | LocalArtifactCoverage;
  children?: MapNode[];
}

export const statKeys = [
  "targets",
  "domains",
  "endpoints",
  "gaps",
  "intel",
  "intents",
  "facts",
] as const;

export function message(intl: IntlInstance, key: string, values?: Record<string, string | number>) {
  return intl.formatMessage({ id: "executionMindmap." + key }, values);
}

function nodeId(parent: string, name: string) {
  return parent + "/" + encodeURIComponent(name);
}

export function endpointStatus(endpoint: EndpointCoverage) {
  return endpoint.tested ? "tested" : endpoint.skipped ? "skipped" : "untested";
}

export function sourceLabels(intl: IntlInstance, kinds: readonly ArtifactSourceKind[] = []) {
  return kinds.map((kind) => message(intl, "source." + kind)).join(" · ");
}

function attemptSummary(endpoint: EndpointCoverage, intl: IntlInstance): string {
  const attempts = endpoint.attempts;
  if (!attempts?.length) return "";
  const statuses = [
    ...new Set(
      attempts
        .map((item) => (item.status !== undefined ? String(item.status) : item.error))
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const count = message(intl, "attemptCount", { count: attempts.length });
  return statuses.length ? `${statuses.join("/")} · ${count}` : count;
}

function endpointNode(
  parent: string,
  endpoint: EndpointCoverage,
  intl: IntlInstance,
  showStatus = true,
): MapNode {
  const label = endpoint.method + " " + endpoint.path;
  return {
    id: nodeId(parent, label),
    kind: "endpoint",
    label,
    endpoint,
    subtitle: [
      sourceLabels(intl, endpoint.sources),
      showStatus ? message(intl, endpointStatus(endpoint)) : "",
      attemptSummary(endpoint, intl),
      endpoint.parameters.join(", "),
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

export function orderedEndpoints(domain: DomainCoverage) {
  return domain.endpoints.toSorted(
    (a, b) => Number(endpointStatus(a) !== "untested") - Number(endpointStatus(b) !== "untested"),
  );
}

export function configKeys(artifact: CoverageArtifact | LocalArtifactCoverage) {
  return "configKeys" in artifact ? artifact.configKeys : (artifact.intelClues ?? []);
}

export function artifactLabel(
  intl: IntlInstance,
  artifact: CoverageArtifact | LocalArtifactCoverage,
) {
  if (artifact.kind) return sourceLabels(intl, [artifact.kind]);
  return configKeys(artifact).length ? message(intl, "source.config") : "";
}

function artifactNode(
  parent: string,
  artifact: CoverageArtifact | LocalArtifactCoverage,
  intl: IntlInstance,
  view: AssetView = "all",
): MapNode {
  const id = nodeId(parent, artifact.path);
  const names = (values: string[], kind: "parameter" | "clue") =>
    values.map(
      (label): MapNode => ({
        id: nodeId(id + "/" + kind, label),
        kind,
        label,
        subtitle: message(intl, kind === "parameter" ? "intelParameters" : "intelKeys"),
      }),
    );
  const routes =
    "endpoints" in artifact
      ? artifact.endpoints.filter(
          (route) => view === "all" || (endpointStatus(route) === "untested") === (view === "gaps"),
        )
      : [];
  const parameters =
    view === "gaps"
      ? artifact.unreferencedParameters
      : view === "covered"
        ? []
        : artifact.parameters;
  return {
    id,
    kind: "script",
    label: artifact.path,
    artifact,
    subtitle: artifactLabel(intl, artifact),
    children: [
      ...routes.map((route) =>
        endpointNode(id, route, intl, !("hostname" in artifact && artifact.hostname)),
      ),
      ...names(parameters, "parameter"),
      ...(view === "all" ? names(configKeys(artifact), "clue") : []),
    ],
  };
}

function intelDomainNode(domain: DomainCoverage, intl: IntlInstance): MapNode {
  const id = nodeId("intel", domain.hostname);
  return {
    id,
    kind: "intel-domain",
    label: domain.hostname,
    domain,
    subtitle: message(intl, "scriptCount", { count: domain.scripts.length }),
    children: domain.scripts.map((script) => artifactNode(id, script, intl)),
  };
}

function domainNode(
  parent: string,
  domain: DomainCoverage,
  intl: IntlInstance,
  view: AssetView,
): MapNode {
  const id = nodeId(parent, domain.hostname);
  const endpoints = orderedEndpoints(domain).filter(
    (entry) => view === "all" || (endpointStatus(entry) !== "untested") === (view === "covered"),
  );
  const children = endpoints.map((entry) => endpointNode(id, entry, intl));
  if (view !== "covered") {
    for (const script of domain.scripts) {
      if (!script.unreferencedParameters.length) continue;
      const scriptId = nodeId(id + "/js", script.path);
      children.push({
        id: scriptId,
        kind: "script",
        label: script.path,
        artifact: script,
        count: script.unreferencedParameters.length,
        subtitle: [artifactLabel(intl, script), message(intl, "unreferenced")]
          .filter(Boolean)
          .join(" · "),
        children: script.unreferencedParameters.map((label) => ({
          id: nodeId(scriptId, label),
          kind: "parameter",
          label,
        })),
      });
    }
  }
  const tested = domain.endpoints.filter((entry) => entry.tested).length;
  const endpointSummary = message(intl, "endpointSummary", {
    total: domain.endpoints.length,
    tested,
    untested: domain.endpoints.filter((entry) => endpointStatus(entry) === "untested").length,
  });
  return {
    id,
    kind: "domain",
    label: domain.hostname,
    domain,
    count: domain.endpoints.length,
    children,
    subtitle: endpointSummary,
  };
}

export function buildMindmap(
  { report, targets }: MindmapProjection,
  intl: IntlInstance,
  view: AssetView = "all",
) {
  const intelDomains = report.businessLines.flatMap((line) =>
    line.domains.filter((domain) => domain.role === "intel" && domain.scripts.length > 0),
  );
  const hosts = targets
    .filter((target) => target.includes("://"))
    .map((target) => new URL(target).hostname);
  const priority = new Map(
    [...new Set([...hosts, ...(report.targetHostnames ?? [])])].map((host, i) => [host, i]),
  );
  const rank = (domain: DomainCoverage) => priority.get(domain.hostname) ?? Number.MAX_SAFE_INTEGER;
  const lines = report.businessLines
    .map((line) => ({
      ...line,
      domains: line.domains
        .filter((domain) => domain.role !== "intel")
        .sort((a, b) => rank(a) - rank(b) || a.hostname.localeCompare(b.hostname)),
    }))
    .filter((line) => line.domains.length)
    .sort(
      (a, b) =>
        rank(a.domains[0]!) - rank(b.domains[0]!) || a.rootDomain.localeCompare(b.rootDomain),
    );
  const businesses: MapNode[] = [];
  const files = report.localArtifacts ?? [];
  const localTargets = files.filter((file) => !file.hostname);
  let gapCount = report.openIntents.length;
  let endpointCount = 0;
  for (const file of localTargets) {
    endpointCount += file.endpoints.length;
    gapCount +=
      file.endpoints.filter((entry) => endpointStatus(entry) === "untested").length +
      file.unreferencedParameters.length;
  }
  for (const line of lines) {
    const id = nodeId("domains", line.rootDomain);
    const children: MapNode[] = [];
    for (const domain of line.domains) {
      endpointCount += domain.endpoints.length;
      const pendingParameters = new Set(
        domain.scripts.flatMap((script) => script.unreferencedParameters),
      );
      const untested = domain.endpoints.filter(
        (entry) => endpointStatus(entry) === "untested",
      ).length;
      const gaps = untested + pendingParameters.size;
      gapCount += gaps;
      if (view === "gaps" && !gaps) continue;
      if (view === "covered" && !domain.covered && untested === domain.endpoints.length) continue;
      children.push(domainNode(id, domain, intl, view));
    }
    if (!children.length) continue;
    businesses.push({
      id,
      kind: "business",
      label: line.rootDomain,
      count: children.length,
      subtitle: message(intl, "business"),
      children,
    });
  }
  const stats = {
    targets: targets.length + localTargets.length,
    domains: lines.reduce((sum, line) => sum + line.domains.length, 0),
    endpoints: endpointCount,
    gaps: gapCount,
    intel: intelDomains.length + files.length,
    intents: report.openIntents.length,
    facts: report.facts.length,
  };
  const section = (
    kind: Section,
    count: number,
    children: MapNode[],
    subtitle?: string,
  ): MapNode => ({
    id: kind,
    kind,
    count,
    children,
    label: message(intl, "section." + kind),
    subtitle,
  });
  const notes = (values: string[], parent: string): MapNode[] =>
    values.map((label) => ({ id: nodeId(parent, label), kind: "item", label }));
  const visibleFiles =
    view === "all"
      ? files
      : localTargets.filter(
          (file) =>
            (view === "gaps" && file.unreferencedParameters.length > 0) ||
            file.endpoints.some(
              (route) => (endpointStatus(route) === "untested") === (view === "gaps"),
            ),
        );
  const sources = [
    ...(view === "all" ? intelDomains.map((domain) => intelDomainNode(domain, intl)) : []),
    ...visibleFiles.map((file) =>
      artifactNode(nodeId("intel/local", file.hostname ?? ""), file, intl, view),
    ),
  ];
  const tree: MapNode = {
    id: "root",
    kind: "root",
    label: message(intl, "root"),
    children: [
      section(
        "domains",
        businesses.reduce((sum, line) => sum + (line.count ?? 0), 0),
        businesses,
        message(intl, "businessSummary", { count: businesses.length }),
      ),
      section("intel", sources.length, sources),
      section(
        "intents",
        stats.intents,
        notes(report.openIntents, "intents"),
        message(intl, stats.intents ? "pendingIntents" : "emptyIntents"),
      ),
      section("facts", stats.facts, notes(report.facts, "facts"), message(intl, "negativeResults")),
    ],
  };
  return { tree, stats, defaultExpanded: new Set<string>() };
}
