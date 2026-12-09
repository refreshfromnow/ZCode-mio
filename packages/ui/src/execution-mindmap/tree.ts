import type { DomainCoverage, EndpointCoverage } from "@zcode/shared/execution-coverage";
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
  endpointSummary?: string;
  count?: number;
  domain?: DomainCoverage;
  children?: MapNode[];
}

export const checks = ["http", "parameterBoundary", "openApi"] as const;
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

function endpointNode(parent: string, endpoint: EndpointCoverage, intl: IntlInstance): MapNode {
  const label = endpoint.method + " " + endpoint.path;
  return {
    id: nodeId(parent, label),
    kind: "endpoint",
    label,
    subtitle: [
      message(intl, endpoint.tested ? "tested" : "untested"),
      endpoint.parameters.join(", "),
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

export function orderedEndpoints(domain: DomainCoverage) {
  return domain.endpoints.toSorted((a, b) => Number(a.tested) - Number(b.tested));
}

function intelDomainNode(domain: DomainCoverage, intl: IntlInstance): MapNode {
  const id = nodeId("intel", domain.hostname);
  return {
    id,
    kind: "intel-domain",
    label: domain.hostname,
    domain,
    subtitle: message(intl, "scriptCount", { count: domain.scripts.length }),
    children: domain.scripts.map((script) => {
      const scriptId = nodeId(id, script.path);
      return {
        id: scriptId,
        kind: "script",
        label: script.path,
        children: [
          ...script.parameters.map(
            (label): MapNode => ({
              id: nodeId(scriptId + "/params", label),
              kind: "parameter",
              label,
              subtitle: message(intl, "intelParameters"),
            }),
          ),
          ...(script.intelClues ?? []).map(
            (label): MapNode => ({
              id: nodeId(scriptId + "/keys", label),
              kind: "clue",
              label,
              subtitle: message(intl, "intelKeys"),
            }),
          ),
        ],
      };
    }),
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
    (entry) => view === "all" || entry.tested === (view === "covered"),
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
        count: script.unreferencedParameters.length,
        subtitle: message(intl, "unreferenced"),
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
    untested: domain.endpoints.length - tested,
  });
  const states = checks.map(
    (key) => message(intl, key) + " " + message(intl, domain.checks[key] ? "done" : "missing"),
  );
  return {
    id,
    kind: "domain",
    label: domain.hostname,
    domain,
    count: domain.endpoints.length,
    children,
    endpointSummary,
    subtitle: [endpointSummary, ...states].join(" · "),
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
  let gapCount = 0;
  let endpointCount = 0;
  for (const line of lines) {
    const id = nodeId("domains", line.rootDomain);
    const children: MapNode[] = [];
    for (const domain of line.domains) {
      endpointCount += domain.endpoints.length;
      const scriptCount = domain.scripts.filter(
        (script) => script.unreferencedParameters.length > 0,
      ).length;
      const untested = domain.endpoints.filter((entry) => !entry.tested).length;
      const gaps = Number(!domain.covered) + untested + scriptCount;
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
    targets: targets.length,
    domains: lines.reduce((sum, line) => sum + line.domains.length, 0),
    endpoints: endpointCount,
    gaps: gapCount,
    intel: intelDomains.length,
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
      section(
        "intel",
        view === "all" ? stats.intel : 0,
        view === "all" ? intelDomains.map((domain) => intelDomainNode(domain, intl)) : [],
      ),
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
