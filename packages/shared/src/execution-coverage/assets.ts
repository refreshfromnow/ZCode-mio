import { parse } from "tldts";

const METHOD = /\b(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s*$/i;
const DOC_PATH =
  /(?:^|\/)(?:(?:swagger(?:-ui)?|openapi|api-docs)(?:\.(?:json|ya?ml|html))?|graphql|graphiql|actuator)(?:\/|$)/i;
const SCRIPT_PATH = /\.m?js$/i;
const URL_TOKEN =
  /(?<![A-Za-z0-9_@./-])(?:https?:\/\/[^\s"'`<>，。；、（）]+|(?:[a-z0-9][a-z0-9-]*\.)+[a-z][a-z0-9-]+\.*(?::\d+)?(?:\/[^\s"'`<>，。；、（）]*)?)/gi;
const REVIEW =
  /(?:\b(?:assess(?:ment)?|audit|review|verify|check|test|evaluate|inspect|coverage|security|recon(?:naissance)?|scan(?:ning)?|pentest(?:ing)?)\b|评估|审计|核查|复核|检查|测试|覆盖|梳理|排查|盘点|分析|渗透|安全|探测|侦察|扫描)/i;
const SUBJECT =
  /(?:\b(?:apis?|sites?|websites?|endpoints?|coverage|http|openapi|connectivity|security|recon(?:naissance)?|pentest(?:ing)?|penetration test(?:ing)?|services?|hosts?|subdomains?|targets?|assets?)\b|站点|网站|接口|连通性|覆盖|域名|渗透|安全|侦察|目标|资产|子域|服务)/i;
const DIRECT_TARGET =
  /(?:\b(?:assess|audit|review|verify|check|test|evaluate|inspect|scan|pentest|recon)\s+|(?:评估|审计|复核|检查|测试|梳理|排查|盘点|分析|渗透|探测|侦察|扫描)(?:一下)?)\s*\[url\]/i;
const GOAL_PREFIX = /^\/(?:goal|target)(?:\s+|$)/i;
const CONTINUED_REVIEW =
  /(?:\b(?:continue|resume|revisit)\b[^.!?\n]{0,50}\b(?:assessment|coverage review|api review|site review|audit)\b|(?:继续|接着|恢复)[^。！？\n]{0,25}(?:评估|覆盖度?复核|接口复核|站点复核|审计))/i;
const CODE_TASK = [
  /^(?:please\s+)?(?:implement|write|add|fix|refactor)\b[^.!?\n]{0,100}\b(?:unit tests?|integration tests?|tests? for|analy[sz]er|feature|code|client|component|function)\b/i,
  /^(?:请)?(?:在.{0,30})?(?:实现|修复|编写|新增|重构).{0,80}(?:机制|分析器|单元测试|测试用例|代码|客户端|组件|函数)/,
  /^(?:请)?(?:梳理|排查|盘点|分析)(?:一下)?\s*(?:这段|这份|当前|本地)?\s*(?:API\s*)?(?:客户端)?(?:源码|代码|单元测试|测试用例|编译错误)/i,
];

export function isCodeTask(request: string): boolean {
  const text = request.trim().replace(GOAL_PREFIX, "");
  return CODE_TASK.some((pattern) => pattern.test(text));
}

export function continuesCoverageReview(request: string): boolean {
  return CONTINUED_REVIEW.test(request) && !isCodeTask(request);
}

export function httpUrl(value: string, base?: URL): URL | undefined {
  try {
    const url = new URL(value, base);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    url.hostname = url.hostname.toLowerCase().replace(/\.+$/, "");
    return url;
  } catch {
    return undefined;
  }
}

export function rootDomain(hostname: string): string | undefined {
  const result = parse(hostname, { allowPrivateDomains: true });
  return result.domain ?? (result.isIp || hostname === "localhost" ? hostname : undefined);
}

// 历史中可以出现 IP、localhost 和文件名。推导范围只采用有公共或私有后缀的域名及保留测试域。
export function isRegistrableHost(hostname: string): boolean {
  const suffix = parse(hostname, { allowPrivateDomains: true });
  return Boolean(
    suffix.domain &&
    (suffix.isIcann || suffix.isPrivate || /\.(?:test|example|invalid|local)$/i.test(hostname)),
  );
}

function cleanToken(value: string): string {
  return value.replace(/[)\],;.!?]+$/, "");
}

function absoluteReferences(text: string): { url: URL; method: string; index: number }[] {
  const references: { url: URL; method: string; index: number }[] = [];
  for (const match of text.matchAll(URL_TOKEN)) {
    const token = cleanToken(match[0]);
    const hasScheme = /^https?:\/\//i.test(token);
    // axios.get 等成员调用也符合裸域名的拼写，括号标明这里是方法调用。
    if (!hasScheme && text[match.index + match[0].length] === "(") continue;
    const url = httpUrl(hasScheme ? token : `https://${token}`);
    if (!url) continue;
    if (!hasScheme && !isRegistrableHost(url.hostname)) continue;
    const prefix = text.slice(Math.max(0, match.index - 12), match.index);
    references.push({
      url,
      method: prefix.match(METHOD)?.[1]?.toUpperCase() ?? "GET",
      index: match.index,
    });
  }
  return references;
}

function hasReviewIntent(request: string): boolean {
  const prose = request.trim().replace(GOAL_PREFIX, "").replace(URL_TOKEN, " [url] ");
  return REVIEW.test(prose) && (SUBJECT.test(prose) || DIRECT_TARGET.test(prose));
}

export function goalCoverageTargets(objective: string): URL[] {
  if (isCodeTask(objective)) return [];
  return absoluteReferences(objective)
    .map(({ url }) => url)
    .filter((url) => rootDomain(url.hostname));
}

export function isExecutionCoverageGoal(objective: string): boolean {
  return (
    !isCodeTask(objective) &&
    (hasReviewIntent(objective) || goalCoverageTargets(objective).length > 0)
  );
}

export function commandGoal(request: string): string | undefined {
  const text = request.trim();
  return GOAL_PREFIX.test(text) ? text.replace(GOAL_PREFIX, "") : undefined;
}

export function reviewTargets(request: string): URL[] {
  const goal = commandGoal(request);
  if (goal !== undefined) return goalCoverageTargets(goal);
  return hasReviewIntent(request) ? goalCoverageTargets(request) : [];
}

export function isScript(pathname: string): boolean {
  return SCRIPT_PATH.test(pathname);
}

export function isDocumentation(pathname: string): boolean {
  return DOC_PATH.test(pathname);
}

export function parameterNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(
    /\b(?:searchParams|params)\s*\.\s*(?:get|has|set|append)\s*\(\s*["']([\w.[\]-]+)["']/g,
  )) {
    names.add(match[1]!);
  }
  for (const match of text.matchAll(/\b(?:JSON\.stringify|URLSearchParams)\s*\(\s*\{([^{}]*)\}/g)) {
    for (const key of match[1]!.matchAll(/(?:^|,)\s*["']?([a-zA-Z_$][\w$.-]*)["']?\s*(?=:|,|$)/g))
      names.add(key[1]!);
  }
  return names;
}

export type AddReference = (
  method: string,
  url: URL,
  parameters?: Iterable<string>,
  origin?: "openapi" | "request",
  rawPath?: string,
) => void;

export function endpointPath(pathname: string): string {
  return pathname.replace(/%7B([\w.-]+)%7D/gi, "{$1}");
}

export function observeText(
  text: string,
  source: URL | undefined,
  add: AddReference,
  fallback?: URL,
  targetRoots?: ReadonlySet<string>,
): void {
  const references = absoluteReferences(text);
  const matching = targetRoots
    ? references.filter(({ url }) => targetRoots.has(rootDomain(url.hostname) ?? ""))
    : references;
  // 页面常常同时引用第三方资源。相对接口归属已知响应来源，或片段中唯一的目标来源。
  const matchedOrigin = new Set(matching.map(({ url }) => url.origin)).size === 1;
  const base = source ?? (matchedOrigin ? matching[0]?.url : fallback);
  const scriptParams = new Set<string>();
  const callArguments = new Set<number>();
  for (const match of text.matchAll(
    /\b(?:fetch|axios\.(get|head|post|put|patch|delete|options))\s*\(\s*(["'`])([^"'`\\\r\n]+)\2(?:\s*,\s*\{((?:[^{}]|\{[^{}]*\})*)\})?/gi,
  )) {
    const literal = match[3]!;
    if (literal.includes("${")) continue;
    const url = httpUrl(literal, base);
    if (!url) continue;
    callArguments.add(match.index + match[0].indexOf(match[2]!) + 1);
    const options = match[4] ?? "";
    const method =
      match[1] ??
      options.match(/\bmethod\s*:\s*["'](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["']/i)?.[1];
    const names = parameterNames(options);
    add(method?.toUpperCase() ?? "GET", url, names);
    for (const name of [...url.searchParams.keys(), ...names]) scriptParams.add(name);
  }
  for (const { method, url, index } of references) {
    if (!callArguments.has(index)) add(method, url);
  }
  if (base) {
    for (const match of text.matchAll(/(["'`])(\/api\/[^\s"'`\\<>]*)\1/gi)) {
      if (callArguments.has(match.index + 1) || match[2]!.includes("${")) continue;
      const url = httpUrl(match[2]!, base);
      if (url)
        add(
          text
            .slice(Math.max(0, match.index - 12), match.index)
            .match(METHOD)?.[1]
            ?.toUpperCase() ?? "GET",
          url,
        );
    }
    for (const match of text.matchAll(
      /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/(?!\/)[^\s"'`<>，。；、]*)/gi,
    )) {
      const url = httpUrl(cleanToken(match[2]!), base);
      if (url) add(match[1]!.toUpperCase(), url);
    }
    for (const match of text.matchAll(
      /(?:src\s*=\s*|(?:import|from)\s*)["']([^"']+\.m?js(?:\?[^"']*)?)["']/gi,
    )) {
      const url = httpUrl(match[1]!, base);
      if (url) add("GET", url);
    }
  }
  const scripts = references.filter(({ url }) => isScript(url.pathname));
  const script =
    source && isScript(source.pathname)
      ? source
      : scripts.length === 1
        ? scripts[0]?.url
        : undefined;
  if (script) add("GET", script, [...scriptParams, ...parameterNames(text)]);
}
