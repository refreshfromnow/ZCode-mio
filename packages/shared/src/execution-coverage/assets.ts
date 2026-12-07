import { parse } from "tldts";

const METHOD = /\b(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s*$/i;
const DOC_PATH =
  /(?:^|\/)(?:(?:swagger(?:-ui)?|openapi|api-docs)(?:\.(?:json|ya?ml|html))?|graphql|graphiql|actuator)(?:\/|$)/i;
const SCRIPT_PATH = /\.m?js$/i;
const URL_TOKEN =
  /(?<![A-Za-z0-9_@./-])(?:https?:\/\/[^\s"'`<>，。；、（）]+|(?:[a-z0-9][a-z0-9-]*\.)+[a-z][a-z0-9-]+\.*(?::\d+)?(?:\/[^\s"'`<>，。；、（）]*)?)/gi;
const REVIEW =
  /(?:\b(?:assess(?:ment)?|audit|review|verify|check|test|evaluate|inspect|coverage)\b|评估|审计|核查|复核|检查|测试|覆盖|梳理|排查|盘点|分析)/i;
const SUBJECT =
  /(?:\b(?:apis?|sites?|websites?|endpoints?|coverage|http|openapi|connectivity)\b|站点|网站|接口|连通性|覆盖|域名)/i;
const DIRECT_TARGET =
  /(?:\b(?:assess|audit|review|verify|check|test|evaluate|inspect)\s+|(?:评估|审计|复核|检查|测试|梳理|排查|盘点|分析)(?:一下)?)\s*\[target\]/i;
const CONTINUED_REVIEW =
  /(?:\b(?:continue|resume|revisit)\b[^.!?\n]{0,50}\b(?:assessment|coverage review|api review|site review|audit)\b|(?:继续|接着|恢复)[^。！？\n]{0,25}(?:评估|覆盖度?复核|接口复核|站点复核|审计))/i;
const CODE_TASK = [
  /^(?:please\s+)?(?:implement|write|add|fix|refactor)\b[^.!?\n]{0,100}\b(?:unit tests?|integration tests?|tests? for|analy[sz]er|feature)\b/i,
  /^(?:请)?(?:在.{0,30})?(?:实现|修复|编写|新增).{0,80}(?:机制|分析器|单元测试|测试用例)/,
  /^(?:请)?(?:梳理|排查|盘点|分析)(?:一下)?\s*(?:这段|这份|当前|本地)?\s*(?:API\s*)?(?:客户端)?(?:源码|代码|单元测试|测试用例|编译错误)/i,
];

function isCodeTask(request: string): boolean {
  const text = request.trim();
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

function cleanToken(value: string): string {
  return value.replace(/[)\],;.!?]+$/, "");
}

function absoluteReferences(text: string): { url: URL; method: string; index: number }[] {
  const references: { url: URL; method: string; index: number }[] = [];
  for (const match of text.matchAll(URL_TOKEN)) {
    const token = cleanToken(match[0]);
    const hasScheme = /^https?:\/\//i.test(token);
    const url = httpUrl(hasScheme ? token : `https://${token}`);
    if (!url) continue;
    if (!hasScheme) {
      const suffix = parse(url.hostname, { allowPrivateDomains: true });
      if (
        !suffix.isIcann &&
        !suffix.isPrivate &&
        !/\.(?:test|example|invalid|local)$/i.test(url.hostname)
      )
        continue;
    }
    const prefix = text.slice(Math.max(0, match.index - 12), match.index);
    references.push({
      url,
      method: prefix.match(METHOD)?.[1]?.toUpperCase() ?? "GET",
      index: match.index,
    });
  }
  return references;
}

export function reviewTargets(request: string): URL[] {
  if (!REVIEW.test(request) || isCodeTask(request)) return [];
  const prose = request.replace(URL_TOKEN, " [target] ");
  if (!REVIEW.test(prose) || !(SUBJECT.test(prose) || DIRECT_TARGET.test(prose))) return [];
  return absoluteReferences(request)
    .map(({ url }) => url)
    .filter((url) => rootDomain(url.hostname));
}

export function isScript(url: URL): boolean {
  return SCRIPT_PATH.test(url.pathname);
}

export function isDocumentation(url: URL): boolean {
  return DOC_PATH.test(url.pathname);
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
) => void;

export function endpointPath(url: URL): string {
  return url.pathname.replace(/%7B([\w.-]+)%7D/gi, "{$1}");
}

export function observeText(
  text: string,
  source: URL | undefined,
  add: AddReference,
  fallback?: URL,
): void {
  const references = absoluteReferences(text);
  const origins = new Set(references.map(({ url }) => url.origin));
  const base =
    source ?? (origins.size === 1 ? references[0]?.url : origins.size === 0 ? fallback : undefined);
  const scriptParams = new Set<string>();
  const fetchArguments = new Set<number>();
  for (const match of text.matchAll(
    /\bfetch\s*\(\s*["']([^"'\\]+)["'](?:\s*,\s*\{((?:[^{}]|\{[^{}]*\})*)\})?/g,
  )) {
    const url = httpUrl(match[1]!, base);
    if (!url) continue;
    fetchArguments.add(match.index + match[0].indexOf(match[1]!));
    const options = match[2] ?? "";
    const method = options.match(
      /\bmethod\s*:\s*["'](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["']/i,
    )?.[1];
    const names = parameterNames(options);
    add(method?.toUpperCase() ?? "GET", url, names);
    for (const name of [...url.searchParams.keys(), ...names]) scriptParams.add(name);
  }
  for (const { method, url, index } of references) {
    if (!fetchArguments.has(index)) add(method, url);
  }
  if (base) {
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
  const scripts = references.filter(({ url }) => isScript(url));
  const script =
    source && isScript(source) ? source : scripts.length === 1 ? scripts[0]?.url : undefined;
  if (script) add("GET", script, [...scriptParams, ...parameterNames(text)]);
}
