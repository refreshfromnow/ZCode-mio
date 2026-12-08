import type { DomainCoverage, EndpointCoverage } from "@zcode/shared/execution-coverage";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type { MindmapProjection } from "./contract.js";

export type Section = "targets" | "domains" | "covered" | "intents" | "facts" | "gaps";
export type NodeKind =
  | "root"
  | Section
  | "business"
  | "domain"
  | "endpoint"
  | "script"
  | "parameter"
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
export const statKeys = ["targets", "domains", "endpoints", "gaps", "intents", "facts"] as const;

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

function domainNode(
  parent: string,
  domain: DomainCoverage,
  intl: IntlInstance,
  gapsOnly = false,
): MapNode {
  const id = nodeId(parent, domain.hostname);
  const endpoints = gapsOnly ? domain.endpoints.filter((entry) => !entry.tested) : domain.endpoints;
  const children = endpoints.map((entry) => endpointNode(id, entry, intl));
  if (gapsOnly) {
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

export function buildMindmap({ report, targets }: MindmapProjection, intl: IntlInstance) {
  const domains = report.businessLines.flatMap((line) => line.domains);
  const byHost = new Map(domains.map((domain) => [domain.hostname, domain]));
  const businesses: MapNode[] = [];
  const gapLines: MapNode[] = [];
  let gapCount = 0;
  for (const line of report.businessLines) {
    const id = nodeId("domains", line.rootDomain);
    businesses.push({
      id,
      kind: "business",
      label: line.rootDomain,
      count: line.domains.length,
      subtitle: message(intl, "business"),
      children: line.domains.map((domain) => domainNode(id, domain, intl)),
    });
    const gapId = nodeId("gaps", line.rootDomain);
    const children: MapNode[] = [];
    for (const domain of line.domains) {
      const scriptCount = domain.scripts.filter(
        (script) => script.unreferencedParameters.length > 0,
      ).length;
      if (domain.covered && !scriptCount) continue;
      gapCount +=
        Number(!domain.covered) +
        domain.endpoints.filter((entry) => !entry.tested).length +
        scriptCount;
      children.push(domainNode(gapId, domain, intl, true));
    }
    if (children.length)
      gapLines.push({ id: gapId, kind: "business", label: line.rootDomain, children });
  }
  const covered = domains.filter((domain) => domain.covered);
  const stats = {
    targets: targets.length,
    domains: domains.length,
    endpoints: domains.reduce((sum, domain) => sum + domain.endpoints.length, 0),
    gaps: gapCount,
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
        "targets",
        stats.targets,
        targets.map((target) => {
          const id = nodeId("targets", target);
          // 会话推导的根域名代表一组主机，未记录的协议和根站检查状态应保留为空。
          if (!target.includes("://")) {
            return { id, kind: "business", label: target, subtitle: message(intl, "business") };
          }
          const domain = byHost.get(new URL(target).hostname);
          const missing = checks
            .filter((key) => !domain?.checks[key])
            .map((key) => message(intl, key));
          return {
            id,
            kind: "domain",
            label: target,
            domain,
            subtitle: missing.length
              ? message(intl, "missingChecks", { checks: missing.join(" · ") })
              : message(intl, "allChecks"),
          };
        }),
      ),
      section(
        "domains",
        stats.domains,
        businesses,
        message(intl, "businessSummary", { count: businesses.length }),
      ),
      section(
        "covered",
        covered.length,
        covered.map((domain) => domainNode("covered", domain, intl)),
      ),
      section(
        "intents",
        stats.intents,
        notes(report.openIntents, "intents"),
        message(intl, stats.intents ? "pendingIntents" : "emptyIntents"),
      ),
      section("facts", stats.facts, notes(report.facts, "facts"), message(intl, "negativeResults")),
      section("gaps", stats.gaps, gapLines, message(intl, "gapSummary", { count: gapCount })),
    ],
  };
  return { tree, stats };
}
