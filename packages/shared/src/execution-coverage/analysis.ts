import type { DomainCoverage, ExecutionCoverage, ExecutionCoverageInput } from "./types.js";
import {
  commandGoal,
  continuesCoverageReview,
  endpointPath,
  goalCoverageTargets,
  httpUrl,
  isCodeTask,
  isDocumentation,
  isExecutionCoverageGoal,
  isRegistrableHost,
  isScript,
  observeText,
  reviewTargets,
  rootDomain,
  type AddReference,
} from "./assets.js";
import {
  bashDiscoveryText,
  boundaryPairRecorded,
  decodeOutput,
  record,
  requestsFromCall,
  type RecordedRequest,
} from "./requests.js";

interface Endpoint {
  method: string;
  path: string;
  documented: boolean;
  parameters: Set<string>;
  tested: boolean;
  requests: RecordedRequest[];
}

interface Domain {
  hostname: string;
  http: boolean;
  openApi: boolean;
  endpoints: Map<string, Endpoint>;
  scripts: Map<string, Set<string>>;
}

function reviewNotes(
  input: ExecutionCoverageInput,
): Pick<ExecutionCoverage, "facts" | "openIntents"> {
  const facts = new Set<string>();
  const intents = new Set<string>();
  const read = (text: string): void => {
    for (const match of text.matchAll(/\[(Intent|Concluded|Fact):\s*([^\]\r\n]+)\]/gi)) {
      const value = match[2]!.trim().replace(/\s+/g, " ");
      if (!value || /^<.*>$/.test(value)) continue;
      switch (match[1]!.toLowerCase()) {
        case "intent":
          intents.add(value);
          break;
        case "concluded":
          intents.delete(value);
          break;
        case "fact":
          facts.add(value);
          break;
      }
    }
  };
  if (input.memoryText) read(input.memoryText);
  for (const message of input.messages ?? []) if (message.role === "assistant") read(message.text);
  const lastWrite =
    input.todos === undefined
      ? input.toolCalls?.findLast(
          (call) => call.toolName === "TodoWrite" && call.status === "completed",
        )
      : undefined;
  const todos = input.todos ?? record(lastWrite?.input)?.todos;
  for (const item of Array.isArray(todos) ? todos : []) {
    const todo = record(item);
    if (
      typeof todo?.content === "string" &&
      (todo.status === "pending" || todo.status === "in_progress")
    ) {
      const content = todo.content.trim();
      if (content) intents.add(content);
    }
  }
  return { facts: [...facts], openIntents: [...intents] };
}

function observeOutput(
  output: unknown,
  source: URL | undefined,
  add: AddReference,
  fallback: URL | undefined,
  targetRoots?: ReadonlySet<string>,
): void {
  const pending: unknown[] = [output];
  const visited = new Set<object>();
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string") {
      const decoded = decodeOutput(value);
      if (typeof decoded === "string") observeText(decoded, source, add, fallback, targetRoots);
      else pending.push(decoded);
      continue;
    }
    if (value === null || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    const data = record(value);
    const paths = data && record(data.paths);
    const documentBase = source ?? fallback;
    if (paths && documentBase && (data.openapi || data.swagger)) {
      const servers = Array.isArray(data.servers)
        ? data.servers.flatMap((server) => {
            const value = record(server)?.url;
            if (typeof value !== "string" || value.includes("{")) return [];
            const url = httpUrl(value, documentBase);
            return url ? [url] : [];
          })
        : [new URL("/", documentBase)];
      for (const [path, item] of Object.entries(paths)) {
        const operations = record(item);
        if (!path.startsWith("/") || path.startsWith("//") || !operations) continue;
        for (const [method, operation] of Object.entries(operations)) {
          if (!/^(?:get|head|put|post|patch|delete|options)$/i.test(method)) continue;
          const params = [operations.parameters, record(operation)?.parameters].flatMap((list) =>
            Array.isArray(list)
              ? list
                  .map((param) => record(param)?.name)
                  .filter((name): name is string => typeof name === "string")
              : [],
          );
          for (const server of servers) {
            const url = httpUrl(server.pathname.replace(/\/$/, "") + path, server);
            if (url) add(method.toUpperCase(), url, params, "openapi");
          }
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (!["artifactUri", "artifactPath", "prompt", "headers"].includes(key)) pending.push(child);
    }
  }
}

function matchDocumentedRoutes(entries: Endpoint[]): void {
  const templates = entries
    .filter((entry) => entry.documented && /(?:^|\/)\{[\w.-]+\}(?:\/|$)/.test(entry.path))
    .map((entry) => ({ entry, segments: entry.path.split("/") }));
  if (!templates.length) return;
  for (const actual of entries) {
    if (actual.documented || !actual.requests.length) continue;
    const parts = actual.path.split("/");
    const matches = templates.filter(
      ({ entry, segments }) =>
        entry.method === actual.method &&
        segments.length === parts.length &&
        segments.every(
          (segment, i) =>
            segment === parts[i] || (/^\{[\w.-]+\}$/.test(segment) && Boolean(parts[i])),
        ),
    );
    if (matches.length !== 1) continue;
    const { entry, segments } = matches[0]!;
    entry.tested = true;
    for (const request of actual.requests) {
      const parameters = new Map(request.parameters);
      segments.forEach((segment, i) => {
        if (/^\{[\w.-]+\}$/.test(segment))
          parameters.set("path:" + segment.slice(1, -1), parts[i]!);
      });
      entry.requests.push({ ...request, parameters });
    }
  }
}

function summarize(domain: Domain, requestedNames: ReadonlySet<string>): DomainCoverage {
  const entries = [...domain.endpoints.values()];
  matchDocumentedRoutes(entries);
  const checks = {
    http: domain.http,
    parameterBoundary: entries.some((endpoint) => boundaryPairRecorded(endpoint.requests)),
    openApi: domain.openApi,
  };
  const endpoints = entries
    .map(({ method, path, parameters, tested }) => ({
      method,
      path,
      parameters: [...parameters].sort(),
      tested,
    }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const scripts = [...domain.scripts]
    .map(([path, params]) => ({
      path,
      parameters: [...params].sort(),
      unreferencedParameters: [...params].filter((name) => !requestedNames.has(name)).sort(),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const covered = Object.values(checks).every(Boolean) && endpoints.every(({ tested }) => tested);
  return { hostname: domain.hostname, checks, endpoints, scripts, covered };
}

export function isExecutionCoverageRequest(request: string): boolean {
  const goal = commandGoal(request);
  if (goal !== undefined) return isExecutionCoverageGoal(goal);
  return continuesCoverageReview(request) || reviewTargets(request).length > 0;
}

interface ObservedCall {
  requests: RecordedRequest[];
  source?: URL;
  output: unknown;
  discoveryText?: string;
}

function observedGoalTargets(
  messages: ExecutionCoverageInput["messages"],
  calls: readonly ObservedCall[],
): URL[] {
  const origins = new Map<string, URL>();
  const collect: AddReference = (_method, url) => {
    if (!origins.has(url.origin) && isRegistrableHost(url.hostname)) {
      origins.set(url.origin, new URL(url.origin));
    }
  };
  for (const message of messages ?? []) observeText(message.text, undefined, collect);
  for (const { requests, source, output, discoveryText } of calls) {
    for (const request of requests) collect(request.method, request.url);
    if (discoveryText) observeText(discoveryText, undefined, collect);
    observeOutput(output, source, collect, undefined);
  }
  return [...origins.values()];
}

export function analyzeExecutionCoverage(input: ExecutionCoverageInput): ExecutionCoverage {
  let targets = reviewTargets(input.request);
  const goalObjective = isCodeTask(input.request) ? undefined : input.goalObjective;
  const objective = goalObjective ?? commandGoal(input.request);
  const goalTargets = objective ? goalCoverageTargets(objective) : [];
  if (goalObjective) targets.push(...goalTargets);
  const inferTargets =
    !goalTargets.length && Boolean(objective && isExecutionCoverageGoal(objective));
  if (inferTargets) {
    for (const message of input.messages ?? []) {
      if (message.role === "user") targets.push(...goalCoverageTargets(message.text));
    }
  }
  if (!targets.length && !inferTargets && continuesCoverageReview(input.request)) {
    const messages = input.messages ?? [];
    for (let index = messages.length - 1; index >= 0 && !targets.length; index--) {
      const message = messages[index]!;
      if (message.role === "user") targets = reviewTargets(message.text);
    }
  }
  if (!targets.length && !inferTargets) {
    return { businessLines: [], facts: [], openIntents: [], hasGaps: false };
  }
  const calls: ObservedCall[] = (input.toolCalls ?? []).map((call) => {
    const output = decodeOutput(call.output);
    const requests = requestsFromCall(call, output);
    return {
      requests,
      output,
      source: requests.length === 1 ? requests[0]!.url : undefined,
      discoveryText: requests.length ? undefined : bashDiscoveryText(call),
    };
  });
  const explicitTargets = targets;
  // 无地址的评估目标从当前会话推导范围，记忆和合成续跑提示不能引入新的根域名。
  if (inferTargets) targets = [...explicitTargets, ...observedGoalTargets(input.messages, calls)];
  const lines = new Map<string, Map<string, Domain>>();
  const apiParameters = new Map<string, Set<string>>();
  for (const target of targets) lines.set(rootDomain(target.hostname)!, new Map());
  const domainFor = (url: URL): Domain | undefined => {
    const line = lines.get(rootDomain(url.hostname) ?? "");
    if (!line) return;
    let domain = line.get(url.hostname);
    if (!domain) {
      domain = {
        hostname: url.hostname,
        http: false,
        openApi: false,
        endpoints: new Map(),
        scripts: new Map(),
      };
      line.set(url.hostname, domain);
    }
    return domain;
  };
  const add: AddReference = (method, url, names = [], origin, rawPath = url.pathname) => {
    const domain = domainFor(url);
    if (!domain) return;
    if (isScript(rawPath)) {
      const parameters = domain.scripts.get(rawPath) ?? new Set<string>();
      for (const name of [...url.searchParams.keys(), ...names]) parameters.add(name);
      domain.scripts.set(rawPath, parameters);
      return;
    }
    if (rawPath === "/" && !url.search && !origin) return;
    const path = endpointPath(rawPath);
    const key = `${method} ${path}`;
    const endpoint = domain.endpoints.get(key) ?? {
      method,
      path,
      documented: false,
      parameters: new Set<string>(),
      tested: false,
      requests: [],
    };
    endpoint.documented ||= origin === "openapi";
    for (const name of [...url.searchParams.keys(), ...names]) endpoint.parameters.add(name);
    domain.endpoints.set(key, endpoint);
  };
  const sourceTargets = explicitTargets.length ? explicitTargets : targets;
  const targetRoots = new Set(sourceTargets.map((target) => rootDomain(target.hostname)!));
  const defaultSource =
    new Set(sourceTargets.map((target) => target.origin)).size === 1 ? sourceTargets[0] : undefined;
  const readText = (text: string): void => {
    observeText(text, undefined, add, defaultSource, targetRoots);
  };
  readText(input.request);
  if (goalObjective) readText(goalObjective);
  if (input.memoryText) readText(input.memoryText);
  for (const message of input.messages ?? []) readText(message.text);

  for (const { requests, output, source, discoveryText } of calls) {
    for (const request of requests) {
      const { url, method, parameters, rawPath = url.pathname } = request;
      const names = [...parameters.keys()].map((key) => key.slice(key.indexOf(":") + 1));
      add(method, url, names, "request", rawPath);
      const domain = domainFor(url);
      if (domain && request.completed) {
        domain.http = true;
        const documentation = isDocumentation(rawPath);
        if ((method === "GET" || method === "HEAD") && documentation) domain.openApi = true;
        const endpoint = domain.endpoints.get(`${method} ${endpointPath(rawPath)}`);
        if (endpoint) {
          endpoint.tested = true;
          endpoint.requests.push(request);
          if (!documentation && names.length) {
            const root = rootDomain(url.hostname)!;
            const referenced = apiParameters.get(root) ?? new Set<string>();
            for (const name of names) referenced.add(name);
            apiParameters.set(root, referenced);
          }
        }
      }
    }
    if (discoveryText) readText(discoveryText);
    // 批次的公共输出没有单一响应来源。仅按其中明示的来源发现资产。
    observeOutput(
      output,
      source,
      add,
      requests.length > 1 ? undefined : defaultSource,
      targetRoots,
    );
  }
  const businessLines = [...lines]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([root, domains]) => ({
      rootDomain: root,
      domains: [...domains.values()]
        .map((domain) => summarize(domain, apiParameters.get(root) ?? new Set()))
        .sort((a, b) => a.hostname.localeCompare(b.hostname)),
    }));
  const notes = reviewNotes(input);
  const hasGaps =
    notes.openIntents.length > 0 ||
    businessLines.some((line) =>
      line.domains.some(
        (domain) =>
          !domain.covered ||
          domain.scripts.some((script) => script.unreferencedParameters.length > 0),
      ),
    );
  const targetHostnames = [...new Set(explicitTargets.map((target) => target.hostname))].sort();
  return {
    businessLines,
    ...notes,
    hasGaps,
    ...(targetHostnames.length ? { targetHostnames } : {}),
  };
}
