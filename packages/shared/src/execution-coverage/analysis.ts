import type {
  ArtifactSourceKind,
  DomainCoverage,
  EndpointCoverage,
  EndpointTestRecord,
  ExecutionCoverage,
  ExecutionCoverageInput,
  LocalArtifactCoverage,
} from "./types.js";
import {
  artifactKind,
  commandGoal,
  continuesCoverageReview,
  displayCoveragePath,
  endpointPath,
  goalCoverageTargets,
  hasReviewIntent,
  hasReverseIntent,
  isCodeTask,
  isExecutionCoverageGoal,
  isPassiveConfig,
  isRegistrableHost,
  isScript,
  maskPathParameters,
  matchesPathTemplate,
  observeText,
  reviewTargets,
  rootDomain,
  type AddReference,
} from "./assets.js";
import { applyExclusions, reviewNotes } from "./coverage-notes.js";
import { recordedLocalArtifacts, type ArtifactRecord } from "./local-artifacts.js";
import { observeOutput, observeResourceXml, type ArtifactMetadata } from "./observations.js";
import {
  bashDiscoveryText,
  decodeOutput,
  record,
  requestsFromCall,
  trimPreview,
  type RecordedRequest,
} from "./requests.js";
import { transcriptRequests, transportFailure } from "./transcript.js";

interface Endpoint {
  method: string;
  path: string;
  documented: boolean;
  parameters: Set<string>;
  sources: Set<ArtifactSourceKind>;
  tested: boolean;
  attempts: EndpointTestRecord[];
}

const MAX_ATTEMPTS_PER_ENDPOINT = 20;

function appendAttempt(target: EndpointTestRecord[], record: EndpointTestRecord): void {
  if (target.length >= MAX_ATTEMPTS_PER_ENDPOINT) return;
  target.push(record);
}

interface Domain {
  hostname: string;
  role: "target" | "intel";
  hasRequest: boolean;
  endpoints: Map<string, Endpoint>;
  scripts: Map<string, ArtifactMetadata & { kind?: ArtifactSourceKind }>;
  outcomes: { method: string; path: string; result: string }[];
}

function parameterNames(url: URL, names: Iterable<string>): string[] {
  return [...url.searchParams.keys(), ...names].filter((name) => /^[\w$.[\]-]+$/.test(name));
}

function matchDocumentedRoutes(
  entries: Endpoint[],
  referenced: Set<string>,
): Map<Endpoint, Endpoint> {
  const aliases = new Map<Endpoint, Endpoint>();
  const templates = entries
    .filter((entry) => entry.documented && /(?:^|\/)\{[\w.-]+\}(?:\/|$)/.test(entry.path))
    .map((entry) => ({ entry, segments: entry.path.split("/") }));
  if (!templates.length) return aliases;
  for (const actual of entries) {
    if (actual.documented) continue;
    const parts = actual.path.split("/");
    const paths = templates.filter(({ segments }) => matchesPathTemplate(segments, parts));
    const matches = paths.filter(({ entry }) => entry.method === actual.method);
    if (matches.length !== 1) {
      if (paths.length)
        actual.path = maskPathParameters(
          parts,
          paths.map(({ segments }) => segments),
        );
      continue;
    }
    const { entry, segments } = matches[0]!;
    aliases.set(actual, entry);
    entry.tested ||= actual.tested;
    for (const name of actual.parameters) entry.parameters.add(name);
    for (const source of actual.sources) entry.sources.add(source);
    for (const attempt of actual.attempts) appendAttempt(entry.attempts, attempt);
    if (actual.tested)
      for (const segment of segments)
        if (/^\{[\w.-]+\}$/.test(segment)) referenced.add(segment.slice(1, -1));
  }
  return aliases;
}

function summarize(domain: Domain, referenced: Set<string>, facts: Set<string>): DomainCoverage {
  const aliases = matchDocumentedRoutes([...domain.endpoints.values()], referenced);
  for (const { method, path, result } of domain.outcomes) {
    const endpoint = domain.endpoints.get(method + " " + path);
    const publicPath = displayCoveragePath(
      endpoint ? (aliases.get(endpoint) ?? endpoint).path : path,
    );
    facts.add(method + " " + domain.hostname + publicPath + " -> " + result);
  }
  const routes = new Map<string, Endpoint>();
  for (const entry of domain.endpoints.values()) {
    if (aliases.has(entry)) continue;
    const path = displayCoveragePath(entry.path);
    const key = entry.method + " " + path;
    const existing = routes.get(key);
    if (existing) {
      existing.tested &&= entry.tested;
      for (const name of entry.parameters) existing.parameters.add(name);
      for (const kind of entry.sources) existing.sources.add(kind);
      for (const attempt of entry.attempts) appendAttempt(existing.attempts, attempt);
    } else routes.set(key, { ...entry, path, attempts: [...entry.attempts] });
  }
  const endpoints = [...routes.values()]
    .map(({ method, path, parameters, tested, sources, attempts }) => ({
      method,
      path,
      parameters: [...parameters].sort(),
      tested,
      ...(sources.size ? { sources: [...sources].sort() } : {}),
      ...(attempts.length ? { attempts } : {}),
    }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const scripts = [...domain.scripts]
    .map(([path, { kind, parameters, intelClues }]) => ({
      path,
      ...(kind && { kind }),
      parameters: [...parameters].sort(),
      unreferencedParameters: [],
      ...(intelClues.size ? { intelClues: [...intelClues].sort() } : {}),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  return { hostname: domain.hostname, role: domain.role, endpoints, scripts, covered: true };
}

export function isExecutionCoverageRequest(request: string): boolean {
  const goal = commandGoal(request);
  if (goal !== undefined) return isExecutionCoverageGoal(goal);
  return (
    continuesCoverageReview(request) ||
    reviewTargets(request).length > 0 ||
    hasReverseIntent(request)
  );
}

interface ObservedCall {
  toolName: string;
  command?: string;
  browser: boolean;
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
    observeOutput(output, source, collect);
  }
  return [...origins.values()];
}

function observedCalls(input: ExecutionCoverageInput, transcript: boolean): ObservedCall[] {
  const calls: ObservedCall[] = [];
  for (const call of input.toolCalls ?? []) {
    if (
      call.toolName !== "WebFetch" &&
      call.toolName !== "Bash" &&
      !/^(?:mcp__[\w.-]+__)?browser_[\w-]+$/.test(call.toolName)
    )
      continue;
    const output = decodeOutput(call.output);
    const native = requestsFromCall(call, output);
    const requests = transcript ? transcriptRequests(call, output, native) : native;
    const rawCommand = call.toolName === "Bash" ? record(call.input)?.command : undefined;
    calls.push({
      toolName: call.toolName,
      ...(typeof rawCommand === "string" ? { command: trimPreview(rawCommand, 500) } : {}),
      requests,
      output,
      browser: call.status === "completed" && /browser_[\w-]+$/.test(call.toolName),
      source: requests.length === 1 ? requests[0]!.url : undefined,
      discoveryText: requests.length ? undefined : bashDiscoveryText(call),
      failure: transcript && requests.length === 1 ? transportFailure(call, output) : undefined,
    });
  }
  return calls;
}

function readArtifact(
  file: ArtifactRecord,
  binding: URL | undefined,
  add: AddReference,
  domain: Domain | undefined,
  includeLocalDetails = false,
): LocalArtifactCoverage {
  const metadata: ArtifactMetadata = { parameters: new Set(), intelClues: new Set() };
  const routes = new Map<string, EndpointCoverage>();
  // 无主机的相对引用只用于 URL 解析，临时来源不进入报告或域名清单。
  const base = binding ?? new URL("https://local-artifact.invalid/");
  const collect: AddReference = (method, url, names = [], options = {}) => {
    const params = parameterNames(url, names);
    if (!options.artifact && !options.intelClues && !isScript(url.pathname)) {
      const path =
        (url.origin === base.origin ? "" : url.origin) + displayCoveragePath(url.pathname);
      const key = method + " " + path;
      const route = routes.get(key) ?? {
        method,
        path,
        parameters: [],
        sources: [file.kind],
        tested: false,
      };
      route.parameters = [...new Set([...route.parameters, ...params])].sort();
      routes.set(key, route);
      for (const name of params) metadata.parameters.add(name);
    }
    if (options.artifact || options.intelClues || (!binding && url.origin === base.origin)) return;
    add(method, url, params, { ...options, sourceKind: file.kind });
  };
  for (const content of file.contents) {
    if (/\.xml$/i.test(file.path) && typeof content === "string") {
      observeResourceXml(content, base, collect, metadata, includeLocalDetails);
      continue;
    }
    observeOutput(content, base, collect, {
      kind: file.kind,
      metadata,
      fileContent: true,
      passiveMode: file.kind === "js" || file.kind === "chunk" ? "script" : false,
      includeLocalDetails,
    });
  }
  if (domain) {
    const path = file.remote ? displayCoveragePath(file.remote.pathname) : file.path;
    const entry = domain.scripts.get(path) ?? {
      kind: file.kind,
      parameters: new Set(),
      intelClues: new Set(),
    };
    for (const name of metadata.parameters) entry.parameters.add(name);
    for (const key of metadata.intelClues) entry.intelClues.add(key);
    domain.scripts.set(path, entry);
  }
  const parameters = [...metadata.parameters].sort();
  return {
    path: file.path,
    kind: file.kind,
    ...(domain && { hostname: domain.hostname }),
    endpoints: [...routes.values()].sort(
      (a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method),
    ),
    parameters,
    unreferencedParameters: [...parameters],
    configKeys: [...metadata.intelClues].sort(),
  };
}

function hasPendingRoutes(endpoints: EndpointCoverage[]) {
  return endpoints.some((entry) => !entry.tested && !entry.skipped);
}

export function analyzeExecutionCoverage(
  input: ExecutionCoverageInput,
  view: "review" | "transcript" = "transcript",
): ExecutionCoverage {
  const messages = input.messages ?? [];
  const users = messages
    .filter((message) => message.role === "user")
    .map((message) => message.text);
  const objective = input.goalObjective ?? commandGoal(input.request);
  const prompts = [input.request, objective ?? "", ...users.toReversed()];
  const relevant = prompts.find((text) => isCodeTask(text) || isExecutionCoverageGoal(text));
  const empty = (): ExecutionCoverage => ({
    businessLines: [],
    openIntents: [],
    facts: [],
    hasGaps: false,
  });
  if (
    isCodeTask(input.request) ||
    (objective && isCodeTask(objective)) ||
    (relevant && isCodeTask(relevant))
  )
    return empty();

  let targets = objective ? goalCoverageTargets(objective) : reviewTargets(input.request);
  if (objective && targets.length && !input.request)
    for (const user of users) targets.push(...reviewTargets(user));
  if (!targets.length && continuesCoverageReview(input.request)) {
    for (const user of users.toReversed()) {
      targets = reviewTargets(user);
      if (targets.length) break;
    }
  }
  const observing = view === "transcript";
  if (!targets.length && (objective || observing)) {
    const supplied = objective || !input.request ? users : [input.request];
    for (const text of supplied) {
      if (isCodeTask(text)) continue;
      if (objective || isExecutionCoverageGoal(text)) targets.push(...goalCoverageTargets(text));
    }
  }
  const explicitReview =
    Boolean(objective && isExecutionCoverageGoal(objective)) ||
    prompts.some((text) => hasReviewIntent(text) || hasReverseIntent(text));
  const calls = observedCalls(input, observing);
  const local = recordedLocalArtifacts(input.toolCalls ?? [], explicitReview);
  const network = calls.filter((call) => call.browser || call.requests.length);
  const infer = Boolean(objective && isExecutionCoverageGoal(objective));
  const notesPresent = messages.some(
    (message) => message.role === "assistant" && /\[(?:Intent|Fact):/i.test(message.text),
  );
  if (
    !targets.length &&
    !infer &&
    !local.files.length &&
    !local.collected &&
    !(observing && (network.length || notesPresent || hasReverseIntent(input.request)))
  )
    return empty();

  const explicitTargets = targets;
  if (!targets.length) {
    const captures = local.files.flatMap((file) => (file.remote ? [file.remote] : []));
    const discoveries = infer
      ? calls.filter(
          (call) =>
            call.browser ||
            call.requests.length ||
            /\b(?:curl|wget|httpx)\b/i.test(call.discoveryText ?? ""),
        )
      : network;
    targets = [...observedGoalTargets(infer ? messages : [], discoveries), ...captures];
  }
  const targetHostnames = new Set(explicitTargets.map((target) => target.hostname));
  const targetRoots = new Set(targets.map((target) => rootDomain(target.hostname)!));
  const defaultSource =
    new Set(targets.map((target) => target.origin)).size === 1 ? targets[0] : undefined;
  const lines = new Map([...targetRoots].map((root) => [root, new Map<string, Domain>()]));
  const referenced = new Map([...targetRoots].map((root) => [root, new Set<string>()]));
  const domainFor = (url: URL): Domain | undefined => {
    const line = lines.get(rootDomain(url.hostname) ?? "");
    if (!line) return;
    const existing = line.get(url.hostname);
    if (existing) return existing;
    const domain: Domain = {
      hostname: url.hostname,
      role: !targetHostnames.size || targetHostnames.has(url.hostname) ? "target" : "intel",
      hasRequest: false,
      endpoints: new Map(),
      scripts: new Map(),
      outcomes: [],
    };
    line.set(url.hostname, domain);
    return domain;
  };
  for (const target of explicitTargets) domainFor(target);
  const add: AddReference = (method, url, names = [], options = {}) => {
    const domain = domainFor(url);
    if (!domain) return;
    const path = endpointPath(options.rawPath ?? url.pathname);
    const params = parameterNames(url, names);
    const kind = options.artifact ?? artifactKind(path);
    if (kind || options.intelClues) {
      const key = displayCoveragePath(path);
      const script = domain.scripts.get(key) ?? {
        kind,
        parameters: new Set(),
        intelClues: new Set(),
      };
      for (const name of params) script.parameters.add(name);
      for (const name of options.intelClues ?? []) script.intelClues.add(name);
      domain.scripts.set(key, script);
      if (options.origin !== "request" || isScript(path)) return;
    }
    if (path === "/" && !url.search && !options.origin && !options.sourceKind) return;
    const key = method + " " + path;
    const entry = domain.endpoints.get(key) ?? {
      method,
      path,
      parameters: new Set(),
      sources: new Set(),
      tested: false,
      documented: false,
      attempts: [],
    };
    entry.documented ||=
      options.origin === "openapi" || (Boolean(options.sourceKind) && path.includes("{"));
    if (options.sourceKind) entry.sources.add(options.sourceKind);
    for (const name of params) entry.parameters.add(name);
    domain.endpoints.set(key, entry);
  };
  const readText = (text: string) =>
    observeText(
      text.replace(/\[Fact:\s*(?:skipped\s+|跳过\s*)[^\]\r\n]*\]/gi, ""),
      undefined,
      add,
      defaultSource,
      targetRoots,
    );
  readText(input.request);
  if (objective) readText(objective);
  if (input.memoryText) readText(input.memoryText);
  for (const message of messages) readText(message.text);
  const includeLocalDetails = Boolean(input.includeLocalDetails);
  const facts = new Set<string>();
  for (const { toolName, command, requests, output, source, discoveryText, failure } of calls) {
    for (const request of requests) {
      const { url, method, parameters, rawPath = url.pathname } = request;
      add(method, url, parameters, { origin: "request", rawPath });
      const domain = domainFor(url);
      if (!domain) continue;
      const status = request.status;
      if (observing) {
        const result =
          request.completed &&
          status !== undefined &&
          ([401, 403, 404, 405, 429].includes(status) || (status >= 500 && status < 600))
            ? "HTTP " + status
            : failure;
        if (result) domain.outcomes.push({ method, path: endpointPath(rawPath), result });
      }
      const entry = domain.endpoints.get(method + " " + endpointPath(rawPath));
      if (entry && includeLocalDetails) {
        appendAttempt(entry.attempts, {
          tool: toolName,
          method,
          url: url.href,
          ...(command ? { command } : {}),
          ...(request.body ? { body: request.body } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(failure ? { error: failure } : {}),
          completed: request.completed,
          ...(request.responsePreview ? { responsePreview: request.responsePreview } : {}),
        });
      }
      if (!request.completed) continue;
      domain.hasRequest = true;
      if (entry) {
        entry.tested = true;
        if (domain.role === "target")
          for (const name of parameters) referenced.get(rootDomain(url.hostname)!)!.add(name);
      }
    }
    if (discoveryText) readText(discoveryText);
    if (source && !targetRoots.has(rootDomain(source.hostname) ?? "")) continue;
    const side =
      targetHostnames.size > 0 && requests.some(({ url }) => !targetHostnames.has(url.hostname));
    const kind = source && artifactKind(source.pathname);
    const staticScript = kind === "js" || kind === "chunk";
    const mode = staticScript
      ? "script"
      : source && isPassiveConfig(source.pathname)
        ? "config"
        : side && source
          ? "html"
          : false;
    const metadata: ArtifactMetadata = { parameters: new Set(), intelClues: new Set() };
    const collect: AddReference = (method, url, names = [], options = {}) => {
      if (side && !staticScript && targetHostnames.has(url.hostname)) return;
      const params = parameterNames(url, names);
      if (kind && !options.artifact && !isScript(url.pathname))
        for (const name of params) metadata.parameters.add(name);
      add(method, url, params, { ...options, sourceKind: options.sourceKind ?? kind });
    };
    observeOutput(output, source, collect, {
      fallback: requests.length > 1 ? undefined : defaultSource,
      targetRoots,
      passiveMode: mode,
      kind,
      metadata: kind ? metadata : undefined,
      includeLocalDetails,
    });
    if (kind && source)
      add("GET", source, metadata.parameters, { artifact: kind, intelClues: metadata.intelClues });
  }
  const files = local.files
    .flatMap((file) => {
      const binding = file.remote ?? defaultSource;
      const domain = binding && domainFor(binding);
      return binding && !domain ? [] : [readArtifact(file, binding, add, domain, includeLocalDetails)];
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  const businessLines = [...lines]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([root, hosts]) => ({
      rootDomain: root,
      domains: [...hosts.values()]
        .filter(
          (domain) =>
            targetHostnames.has(domain.hostname) ||
            domain.hasRequest ||
            domain.scripts.size ||
            [...domain.endpoints.values()].some((entry) => entry.path !== "/"),
        )
        .map((domain) => summarize(domain, referenced.get(root)!, facts))
        .sort((a, b) => a.hostname.localeCompare(b.hostname)),
    }))
    .filter((line) => line.domains.length);
  const domains = businessLines.flatMap((line) => line.domains);
  for (const domain of domains)
    for (const script of domain.scripts)
      script.unreferencedParameters = script.parameters.filter(
        (name) => !referenced.get(rootDomain(domain.hostname)!)?.has(name),
      );
  const notes = reviewNotes(input, domains, includeLocalDetails);
  applyExclusions(notes.facts, domains, files);
  for (const domain of domains)
    domain.covered =
      !hasPendingRoutes(domain.endpoints) &&
      domain.scripts.every((script) => !script.unreferencedParameters.length);
  const hostRoutes = new Map(
    domains.map((domain) => [
      domain.hostname,
      {
        routes: new Map(domain.endpoints.map((entry) => [entry.method + " " + entry.path, entry])),
        pendingNames: new Set(
          domain.scripts.flatMap((artifact) => artifact.unreferencedParameters),
        ),
      },
    ]),
  );
  for (const file of files) {
    if (!file.hostname) continue;
    const domain = hostRoutes.get(file.hostname);
    if (!domain) continue;
    file.unreferencedParameters = file.parameters.filter((name) => domain.pendingNames.has(name));
    for (const route of file.endpoints) {
      const recorded = domain.routes.get(route.method + " " + route.path);
      if (recorded) {
        route.tested = recorded.tested;
        if (recorded.skipped) route.skipped = true;
        if (recorded.attempts?.length) route.attempts = recorded.attempts;
      }
    }
  }
  return {
    businessLines,
    ...notes,
    facts: [...new Set([...notes.facts, ...facts])],
    hasGaps: Boolean(
      notes.openIntents.length ||
      domains.some((domain) => domain.role === "target" && !domain.covered) ||
      files.some(
        (file) =>
          !file.hostname &&
          (hasPendingRoutes(file.endpoints) || file.unreferencedParameters.length),
      ),
    ),
    ...(targetHostnames.size ? { targetHostnames: [...targetHostnames] } : {}),
    ...(files.length ? { localArtifacts: files } : {}),
  };
}
