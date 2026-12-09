import type { DomainCoverage, ExecutionCoverage, ExecutionCoverageInput } from "./types.js";
import {
  commandGoal,
  continuesCoverageReview,
  displayCoveragePath,
  endpointPath,
  goalCoverageTargets,
  httpUrl,
  isCodeTask,
  isDocumentation,
  isExecutionCoverageGoal,
  isPassiveConfig,
  isRegistrableHost,
  isScript,
  matchesPathTemplate,
  maskPathParameters,
  observeText,
  redactCoverageNote,
  reviewTargets,
  rootDomain,
  scriptConfigNames,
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
import { transcriptRequests, transportFailure } from "./transcript.js";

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
  role: "target" | "intel";
  http: boolean;
  openApi: boolean;
  endpoints: Map<string, Endpoint>;
  scripts: Map<string, { parameters: Set<string>; intelClues: Set<string> }>;
  outcomes: { method: string; path: string; result: string }[];
}

function reviewNotes(
  input: ExecutionCoverageInput,
  domains: readonly DomainCoverage[] = [],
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
  const displayNotes = (values: Set<string>) => [
    ...new Set([...values].map((value) => redactCoverageNote(value, domains)).filter(Boolean)),
  ];
  return { facts: displayNotes(facts), openIntents: displayNotes(intents) };
}

function observeOutput(
  output: unknown,
  source: URL | undefined,
  add: AddReference,
  fallback: URL | undefined,
  targetRoots?: ReadonlySet<string>,
  passiveMode: false | "script" | "config" | "html" = false,
): void {
  const pending: unknown[] = [output];
  const visited = new Set<object>();
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string") {
      // HTTP 头和 JSON 中可能包含凭据。只读取可导航的头字段与正文中的资产引用。
      const header = /^HTTP\/[\d.]+[ \t]+\d{3}\b[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n/i.exec(value);
      if (header) {
        for (const line of header[0].split(/\r?\n/))
          if (/^(?:location|link):/i.test(line))
            observeText(line, source, add, fallback, targetRoots);
        pending.push(value.slice(header[0].length));
        continue;
      }
      const decoded = decodeOutput(value);
      if (typeof decoded === "string")
        observeText(decoded, source, add, fallback, targetRoots, passiveMode);
      else pending.push(decoded);
      continue;
    }
    if (value === null || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    const data = record(value);
    if ((passiveMode === "script" || passiveMode === "config") && source && data) {
      const keys = scriptConfigNames(data);
      if (keys.size) add("GET", source, [], { intelClues: keys });
    }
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
            if (url) add(method.toUpperCase(), url, params, { origin: "openapi" });
          }
        }
      }
    }
    if (Array.isArray(value)) for (const item of value) pending.push(item);
    else
      for (const [key, child] of Object.entries(value)) {
        if (
          /^(?:stdout|result|content|body|text|html|snapshot|url|urls|href|src|links|scripts|finalUrl|redirectUrl)$/i.test(
            key,
          )
        )
          pending.push(child);
      }
  }
}

function matchDocumentedRoutes(entries: Endpoint[]): Map<Endpoint, Endpoint> {
  const aliases = new Map<Endpoint, Endpoint>();
  const templates = entries
    .filter((entry) => entry.documented && /(?:^|\/)\{[\w.-]+\}(?:\/|$)/.test(entry.path))
    .map((entry) => ({ entry, segments: entry.path.split("/") }));
  if (!templates.length) return aliases;
  for (const actual of entries) {
    if (actual.documented) continue;
    const parts = actual.path.split("/");
    const matchingPaths = templates.filter(({ segments }) => matchesPathTemplate(segments, parts));
    const matches = matchingPaths.filter(({ entry }) => entry.method === actual.method);
    if (matches.length !== 1) {
      // 模板有歧义时隐藏可能的路径参数，保留每条原始请求独立的检查状态。
      if (matchingPaths.length)
        actual.path = maskPathParameters(
          parts,
          matchingPaths.map(({ segments }) => segments),
        );
      continue;
    }
    const { entry, segments } = matches[0]!;
    aliases.set(actual, entry);
    entry.tested ||= actual.tested;
    for (const name of actual.parameters) entry.parameters.add(name);
    for (const request of actual.requests) {
      const parameters = new Map(request.parameters);
      segments.forEach((segment, i) => {
        if (/^\{[\w.-]+\}$/.test(segment))
          parameters.set("path:" + segment.slice(1, -1), parts[i]!);
      });
      entry.requests.push({ ...request, parameters });
    }
  }
  return aliases;
}

function summarize(
  domain: Domain,
  requestedNames: ReadonlySet<string>,
  facts: Set<string>,
): DomainCoverage {
  const entries = [...domain.endpoints.values()];
  const aliases = matchDocumentedRoutes(entries);
  for (const { method, path, result } of domain.outcomes) {
    const endpoint = domain.endpoints.get(method + " " + path);
    const publicPath = displayCoveragePath(
      endpoint ? (aliases.get(endpoint) ?? endpoint).path : path,
    );
    facts.add(method + " " + domain.hostname + publicPath + " -> " + result);
  }
  const checks = {
    http: domain.http,
    parameterBoundary: entries.some((endpoint) => boundaryPairRecorded(endpoint.requests)),
    openApi: domain.openApi,
  };
  // 多个路径在隐藏会话标识后可能相同。保留未测状态，并为界面提供唯一节点。
  const routes = new Map<string, Pick<Endpoint, "method" | "path" | "tested" | "parameters">>();
  for (const entry of entries) {
    if (aliases.has(entry)) continue;
    const path = displayCoveragePath(entry.path);
    const key = entry.method + " " + path;
    const route = routes.get(key);
    if (route) {
      route.tested &&= entry.tested;
      for (const name of entry.parameters) route.parameters.add(name);
    } else
      routes.set(key, {
        method: entry.method,
        path,
        tested: entry.tested,
        parameters: new Set(entry.parameters),
      });
  }
  const endpoints = [...routes.values()]
    .map((entry) => ({ ...entry, parameters: [...entry.parameters].sort() }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const scripts = [...domain.scripts]
    .map(([path, { parameters, intelClues }]) => ({
      path,
      parameters: [...parameters].sort(),
      unreferencedParameters: [...parameters].filter((name) => !requestedNames.has(name)).sort(),
      ...(intelClues.size ? { intelClues: [...intelClues].sort() } : {}),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const covered = Object.values(checks).every(Boolean) && endpoints.every(({ tested }) => tested);
  return { hostname: domain.hostname, role: domain.role, checks, endpoints, scripts, covered };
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
  failure?: string;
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

export function analyzeExecutionCoverage(
  input: ExecutionCoverageInput,
  view: "review" | "transcript" = "transcript",
): ExecutionCoverage {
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
    const notes = view === "transcript" ? reviewNotes(input) : { facts: [], openIntents: [] };
    return { businessLines: [], ...notes, hasGaps: notes.openIntents.length > 0 };
  }
  const calls: ObservedCall[] = [];
  for (const call of input.toolCalls ?? []) {
    // 两次扫描（推导范围和采集接口）共用来源限制，本地文件与计划输出不能引入站点。
    if (
      call.toolName !== "WebFetch" &&
      call.toolName !== "Bash" &&
      !/^(?:mcp__[\w.-]+__)?browser_[\w-]+$/.test(call.toolName)
    )
      continue;
    const output = decodeOutput(call.output);
    const native = requestsFromCall(call, output);
    const requests = view === "transcript" ? transcriptRequests(call, output, native) : native;
    calls.push({
      requests,
      output,
      source: requests.length === 1 ? requests[0]!.url : undefined,
      discoveryText: requests.length ? undefined : bashDiscoveryText(call),
      failure:
        view === "transcript" && requests.length === 1 ? transportFailure(call, output) : undefined,
    });
  }
  const explicitTargets = targets;
  // 无地址的评估目标从当前会话推导范围，记忆和合成续跑提示不能引入新的根域名。
  if (inferTargets && !explicitTargets.length) targets = observedGoalTargets(input.messages, calls);
  const targetHostnames = new Set(explicitTargets.map((target) => target.hostname));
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
        role: !targetHostnames.size || targetHostnames.has(url.hostname) ? "target" : "intel",
        http: false,
        openApi: false,
        endpoints: new Map(),
        scripts: new Map(),
        outcomes: [],
      };
      line.set(url.hostname, domain);
    }
    return domain;
  };
  const add: AddReference = (method, url, names = [], options = {}) => {
    const domain = domainFor(url);
    if (!domain) return;
    const { origin, rawPath = url.pathname } = options;
    const path = endpointPath(rawPath);
    const parameterNames = [...url.searchParams.keys(), ...names].filter((name) =>
      /^[\w$.[\]-]+$/.test(name),
    );
    if (isScript(path) || (domain.role === "intel" && options.intelClues)) {
      const scriptPath = displayCoveragePath(path);
      const script = domain.scripts.get(scriptPath) ?? {
        parameters: new Set(),
        intelClues: new Set(),
      };
      for (const name of parameterNames) script.parameters.add(name);
      if (domain.role === "intel" && options.intelClues)
        for (const key of options.intelClues) script.intelClues.add(key);
      domain.scripts.set(scriptPath, script);
      return;
    }
    if (rawPath === "/" && !url.search && !origin) return;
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
    for (const name of parameterNames) endpoint.parameters.add(name);
    domain.endpoints.set(key, endpoint);
  };
  const sourceTargets = explicitTargets.length ? explicitTargets : targets;
  for (const target of explicitTargets) domainFor(target);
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

  const facts = new Set<string>();
  for (const { requests, output, source, discoveryText, failure } of calls) {
    for (const request of requests) {
      const { url, method, parameters, rawPath = url.pathname } = request;
      const names = [...parameters.keys()].map((key) => key.slice(key.indexOf(":") + 1));
      add(method, url, names, { origin: "request", rawPath });
      const domain = domainFor(url);
      if (domain && view === "transcript") {
        const status = request.status;
        const outcome =
          request.completed &&
          status !== undefined &&
          ([401, 403, 404, 405, 429].includes(status) || (status >= 500 && status < 600))
            ? "HTTP " + status
            : failure;
        if (outcome) domain.outcomes.push({ method, path: endpointPath(rawPath), result: outcome });
      }
      if (domain && request.completed) {
        domain.http = true;
        const documentation = isDocumentation(rawPath);
        if ((method === "GET" || method === "HEAD") && documentation) domain.openApi = true;
        const endpoint = domain.endpoints.get(`${method} ${endpointPath(rawPath)}`);
        if (endpoint) {
          endpoint.tested = true;
          endpoint.requests.push(request);
          if (domain.role === "target" && !documentation && names.length) {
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
    const includesPassiveHost =
      targetHostnames.size > 0 && requests.some(({ url }) => !targetHostnames.has(url.hostname));
    const singlePassiveScript = Boolean(includesPassiveHost && source && isScript(source.pathname));
    const passiveMode: false | "script" | "config" | "html" = !includesPassiveHost || !source
      ? false
      : singlePassiveScript
        ? "script"
        : isPassiveConfig(source.pathname)
          ? "config"
          : "html";
    // 同业务线静态脚本中显式调用的目标接口反哺目标清单；非脚本旁路响应或混合批次不替目标增加待测路径。
    const addFromSource: AddReference =
      includesPassiveHost && !singlePassiveScript
        ? (method, url, names, options) => {
            if (!targetHostnames.has(url.hostname)) add(method, url, names, options);
          }
        : add;
    observeOutput(
      output,
      source,
      addFromSource,
      requests.length > 1 ? undefined : defaultSource,
      targetRoots,
      passiveMode,
    );
  }
  const businessLines = [...lines]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([root, domains]) => ({
      rootDomain: root,
      domains: [...domains.values()]
        .filter(
          (domain) =>
            targetHostnames.has(domain.hostname) ||
            domain.http ||
            domain.scripts.size > 0 ||
            [...domain.endpoints.values()].some((entry) => displayCoveragePath(entry.path) !== "/"),
        )
        .map((domain) => summarize(domain, apiParameters.get(root) ?? new Set(), facts))
        .sort((a, b) => a.hostname.localeCompare(b.hostname)),
    }))
    .filter((line) => line.domains.length > 0);
  const notes = reviewNotes(
    input,
    businessLines.flatMap((line) => line.domains),
  );
  const hasGaps =
    notes.openIntents.length > 0 ||
    businessLines.some((line) =>
      line.domains.some(
        (domain) =>
          domain.role === "target" &&
          (!domain.covered ||
            domain.scripts.some((script) => script.unreferencedParameters.length > 0)),
      ),
    );
  return {
    businessLines,
    ...notes,
    facts: [...new Set([...notes.facts, ...facts])],
    hasGaps,
    ...(targetHostnames.size ? { targetHostnames: [...targetHostnames] } : {}),
  };
}
