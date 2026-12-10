import { parse } from "tldts";
import type { ArtifactSourceKind, DomainCoverage } from "./types.js";

const METHOD = /\b(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s*$/i;
const DOC_PATH =
  /(?:^|\/)(?:(?:swagger(?:-ui)?|openapi|api-docs)(?:\.(?:json|ya?ml|html))?|graphql|graphiql|actuator\/mappings)(?:\/|$)/i;
const SCRIPT_PATH =
  /\.m?js(?:\.map)?$|\/(?:chunks?|bundles?)\/[^.?#]+$|\/(?:chunk|bundle)(?:[-_][\w-]+)?$/i;
const PASSIVE_CONFIG_PATH =
  /(?:^|\/)[\w.-]*?(?:config|env|settings|manifest|runtime)[\w.-]*\.json$/i;
const CONFIG_FIELD =
  /(?:(?:VITE_|NEXT_PUBLIC_|REACT_APP_)?(?:(?:api|app|secret|private)[_-]?key|client[_-]?(?:id|secret)|access[_-]?key(?:[_-]?(?:id|secret))?|(?:(?:access|refresh|id|auth|api|secret)[_-]?)?token|sentry(?:[_-]?(?:dsn|environment|release|auth[_-]?token))?|dsn|env(?:ironment)?|node_env|(?:api[_-]?)?base[_-]?url|api[_-]?url)|password|secret)/i;
const CONFIG_ASSIGNMENT = new RegExp(
  String.raw`(?<![\w$?&-])["']?(?:` +
    CONFIG_FIELD.source +
    String.raw`|credentials?|(?:proxy-)?authorization|(?:set-)?cookie|x-api-key|x-auth-token)["']?(?:\s*\])?\s*[:：=]\s*`,
  "gi",
);
const CONFIG_NAME = new RegExp("^(?:" + CONFIG_FIELD.source + ")$", "i");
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
const REVERSE_ACTIVITY =
  /反编译|逆向|解包|前端审计|\b(?:decompil(?:e(?:d|r)?|ing|ation)|reverse[- ]engineer(?:ing)?|unpack(?:ing)?|(?:front[- ]?end|client[- ]side) audit|apk|wxapkg|asar|jadx|apktool|chunks?)\b/i;

export function hasReverseIntent(text: string): boolean {
  return REVERSE_ACTIVITY.test(text);
}

const CODE_TASK = [
  /(?:当前仓库|代码库|本项目|代码开发任务)[^。！？\n]{0,100}(?:重构|修复|实现|改造|编写)/,
  /\b(?:fix|debug|refactor|implement)\b[^.!?\n]{0,70}\b(?:bug|codebase|repository|component|unit tests?)\b/i,
  /^(?:(?:please|can you|could you)\s+)?(?:fix|debug|refactor|implement)\b/i,
  /^(?:请|帮我|请帮我)?(?:修复|修正|修改|调试|重构|实现).{0,100}(?:bug|错误|代码|函数|功能|应用|组件|程序|仓库|项目|问题)/i,
  /^(?:please\s+)?(?:implement|write|add|fix|refactor)\b[^.!?\n]{0,100}\b(?:unit tests?|integration tests?|tests? for|analy[sz]er|feature|code|client|component|function)\b/i,
  /^(?:请|请帮我|帮我)?(?:写|补充|开发|调整|添加|更新).{0,70}(?:组件|代码|程序|函数|单元测试|测试用例|脚本|页面|客户端)/i,
  /^(?:(?:please|can you|could you)\s+)?(?:update|debug|build|change|rewrite|extend|write)\b[^.!?\n]{0,100}\b(?:code|tests?|function|component|app|client|implementation|repo(?:sitory)?)\b/i,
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
    if (
      !hasScheme &&
      (!isRegistrableHost(url.hostname) ||
        /\.(?:java|apk|jar|asar|ipa|wxapkg|map|zip)$/i.test(url.hostname))
    )
      continue;
    const prefix = text.slice(Math.max(0, match.index - 12), match.index);
    references.push({
      url,
      method: prefix.match(METHOD)?.[1]?.toUpperCase() ?? "GET",
      index: match.index,
    });
  }
  return references;
}

export function hasReviewIntent(request: string): boolean {
  const prose = request.trim().replace(GOAL_PREFIX, "").replace(URL_TOKEN, " [url] ");
  return REVIEW.test(prose) && (SUBJECT.test(prose) || DIRECT_TARGET.test(prose));
}

export function goalCoverageTargets(objective: string): URL[] {
  if (isCodeTask(objective)) return [];
  return absoluteReferences(discoveryText(objective))
    .map(({ url }) => url)
    .filter((url) => rootDomain(url.hostname));
}

export function isExecutionCoverageGoal(objective: string): boolean {
  return (
    !isCodeTask(objective) &&
    (hasReviewIntent(objective) ||
      hasReverseIntent(objective) ||
      goalCoverageTargets(objective).length > 0)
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

export function artifactKind(path: string): ArtifactSourceKind | undefined {
  if (isDocumentation(path) || /\.(?:gql|graphql)$/i.test(path)) return "api-doc";
  if (isScript(path) || /\.map$/i.test(path)) {
    return /(?:^|[./_-])chunks?(?:[./_-]|$)|(?:^|\/)bundles?\//i.test(path) ? "chunk" : "js";
  }
  return undefined;
}

export function isPassiveConfig(pathname: string): boolean {
  return PASSIVE_CONFIG_PATH.test(pathname);
}

export function isConfigName(name: string): boolean {
  return CONFIG_NAME.test(name);
}

function compactConfigValue(raw: string, limit = 160): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  return clean.length > limit ? clean.slice(0, limit - 1) + "…" : clean;
}

export function scriptConfigEntries(
  input: string | Record<string, unknown>,
  includeValues = false,
): Set<string> {
  const entries = new Map<string, string | undefined>();
  const recordEntry = (key: string, value?: string) => {
    const clean = value !== undefined ? compactConfigValue(value) : undefined;
    if (clean) entries.set(key, clean);
    else if (!entries.has(key)) entries.set(key, undefined);
  };
  if (typeof input !== "string") {
    const queue: { value: unknown; depth: number }[] = [{ value: input, depth: 0 }];
    const visited = new Set<object>();
    while (queue.length) {
      const { value, depth } = queue.pop()!;
      if (!value || typeof value !== "object" || depth > 4 || visited.has(value)) continue;
      visited.add(value);
      if (Array.isArray(value)) {
        for (const item of value) queue.push({ value: item, depth: depth + 1 });
        continue;
      }
      for (const [key, child] of Object.entries(value)) {
        if (/^(?:headers|requestHeaders|responseHeaders)$/i.test(key)) continue;
        if (CONFIG_NAME.test(key)) {
          const scalar =
            includeValues &&
            (typeof child === "string" || typeof child === "number" || typeof child === "boolean")
              ? String(child)
              : undefined;
          recordEntry(key, scalar);
        }
        if (child && typeof child === "object") queue.push({ value: child, depth: depth + 1 });
      }
    }
    return new Set(
      [...entries].map(([key, value]) => (includeValues && value ? `${key} = ${value}` : key)),
    );
  }
  for (const match of input.matchAll(
    /\b(?:put|setProperty|setItem)\(\s*["']([\w.-]+)["']\s*,\s*(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)'|(-?\d+(?:\.\d+)?|true|false))?/gi,
  )) {
    if (isConfigName(match[1]!))
      recordEntry(match[1]!, includeValues ? (match[2] ?? match[3] ?? match[4]) : undefined);
  }
  if (includeValues) {
    for (const match of input.matchAll(
      /(?<![\w$?&-])["']?([a-z_$][\w$-]*)["']?(?:\s*\])?\s*[:=]\s*(?:"((?:\\.|[^"\\\r\n])*)"|'((?:\\.|[^'\\\r\n])*)'|(-?\d+(?:\.\d+)?|true|false)\b)/gi,
    )) {
      if (CONFIG_NAME.test(match[1]!))
        recordEntry(match[1]!, match[2] ?? match[3] ?? match[4]);
    }
  }
  const code = withoutStringValues(input);
  for (const match of code.matchAll(/\b([a-z_$][\w$-]*)["']?(?:\s*\])?\s*(?=[:=.])/gi)) {
    if (CONFIG_NAME.test(match[1]!)) recordEntry(match[1]!);
  }
  for (const match of code.matchAll(/\b(?:import\.meta|process)\.env(?:\.([a-z_$][\w$]*))?/gi)) {
    recordEntry("env");
    if (match[1] && (CONFIG_NAME.test(match[1]) || match[1] === "MODE")) recordEntry(match[1]);
  }
  return new Set(
    [...entries].map(([key, value]) => (includeValues && value ? `${key} = ${value}` : key)),
  );
}

export function scriptConfigNames(input: string | Record<string, unknown>): Set<string> {
  return scriptConfigEntries(input, false);
}

function inlineScriptConfigEntries(html: string, includeValues = false): Set<string> {
  const names = new Set<string>();
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const entry of scriptConfigEntries(match[1]!, includeValues)) names.add(entry);
  }
  return names;
}

export function isDocumentation(pathname: string): boolean {
  return DOC_PATH.test(pathname);
}

export function annotationParameters(text: string): string[] {
  return [
    ...text.matchAll(
      /@(?:Query|Field|Path|QueryParam|PathParam|RequestParam|PathVariable)\s*\(\s*(?:(?:value|name)\s*=\s*)?["']([\w.-]+)["']/gi,
    ),
  ].map((match) => match[1]!);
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
  options?: {
    origin?: "openapi" | "request";
    sourceKind?: ArtifactSourceKind;
    artifact?: ArtifactSourceKind;
    rawPath?: string;
    intelClues?: Iterable<string>;
  },
) => void;

export function endpointPath(pathname: string): string {
  return pathname.replace(/%7B([\w.-]+)%7D/gi, "{$1}");
}

export function displayCoveragePath(
  pathname: string,
  domains: readonly DomainCoverage[] = [],
): string {
  const path = endpointPath(pathname)
    .replace(/;[^/]*/g, "")
    .replace(
      /(\/(?:(?:(?:access|refresh|id|auth)[_-]?)?token|(?:reset[_-]?)?password|(?:client[_-]?)?secret|(?:api|app|secret|access)[_-]?key|session[_-]?id)\/)(?!\{)[^/]+/gi,
      "$1{value}",
    );
  if (!domains.length) return path;
  const parts = path.split("/");
  const templates = domains.flatMap((domain) =>
    domain.endpoints
      .filter((entry) => entry.path.includes("{"))
      .map((entry) => entry.path.split("/"))
      .filter((segments) => matchesPathTemplate(segments, parts)),
  );
  return maskPathParameters(parts, templates);
}

export function matchesPathTemplate(template: string[], actual: string[]): boolean {
  return (
    template.length === actual.length &&
    template.every(
      (segment, i) =>
        segment === actual[i] || (/^\{[\w.-]+\}$/.test(segment) && Boolean(actual[i])),
    )
  );
}

export function maskPathParameters(parts: string[], templates: readonly string[][]): string {
  const visible = [...parts];
  for (const segments of templates)
    segments.forEach((part, i) => {
      if (/^\{[\w.-]+\}$/.test(part)) visible[i] = part;
    });
  return visible.join("/");
}

export function displayCoverageUrl(url: URL, domains: readonly DomainCoverage[] = []): string {
  return (
    url.origin +
    displayCoveragePath(
      url.pathname,
      domains.filter((item) => item.hostname === url.hostname),
    )
  );
}

const PRIVATE_HEADER =
  /\b(proxy-authorization|authorization|set-cookie|cookie|x-api-key|x-auth-token)\s*[:=][^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*/gi;

const JS_STRING = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60/g;
const DATA_CALL =
  /(?:(?:add|set)(?:Encoded)?QueryParameter|addFormDataPart|(?:add|set)?Header|JSON\.stringify|(?:new\s+)?URLSearchParams|(?:searchParams|params|formData|headers)\s*\.\s*(?:set|append)|setRequestHeader)\s*\(/i;
const PAYLOAD_FIELD =
  /(?<![\w$?&-])(?:(?:(?:request|response)\s+)?body|payload|headers|data(?=["']?\s*:)|响应正文|响应体|请求正文|请求体)["']?\s*[:：=]\s*/i;
const DATA_PREFIX = new RegExp("^(?:" + DATA_CALL.source + ")", "i");

function withoutStringValues(text: string): string {
  return text.replace(JS_STRING, (literal, offset: number) =>
    /^["'][\w$.-]+["']$/.test(literal) &&
    /^\s*(?::|\]\s*[:=])/.test(text.slice(offset + literal.length))
      ? literal
      : '""',
  );
}

function expressionEnd(text: string, start: number, firstArgument = false): number {
  let depth = 0;
  let quote = "";
  for (let index = start; index < text.length; index++) {
    const char = text[index]!;
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) {
        quote = "";
        if (!depth) return index + 1;
      }
    } else if (/["'\x60]/.test(char)) quote = char;
    else if (char === "{" || char === "[" || char === "(") depth++;
    else if (firstArgument && depth === 1 && char === ",") return index + 1;
    else if (char === "}" || char === "]" || char === ")") {
      if (--depth === 0) return index + 1;
    } else if (text.startsWith("/*", index)) {
      const end = text.indexOf("*/", index + 2);
      if (end < 0) return text.length;
      index = end + 1;
    } else if (text.startsWith("//", index)) {
      const end = text.indexOf("\n", index + 2);
      if (end < 0) return text.length;
      index = end;
    }
  }
  return text.length;
}

function withoutConfigValues(text: string): string {
  const pieces: string[] = [];
  let previous = 0;
  for (const match of text.matchAll(CONFIG_ASSIGNMENT)) {
    if (match.index < previous) continue;
    const start = match.index + match[0].length;
    let end = start;
    do {
      if (/^[{[("'\x60]/.test(text.charAt(end))) end = expressionEnd(text, end);
      else end += /^[^\s,;}\])"'<>]+/.exec(text.slice(end))?.[0].length ?? 0;
      const plus = /^[ \t]*\+[ \t]*/.exec(text.slice(end));
      if (!plus) break;
      end += plus[0].length;
    } while (end < text.length);
    pieces.push(text.slice(previous, start), "[redacted]");
    previous = end;
  }
  pieces.push(text.slice(previous));
  return pieces.join("");
}

function requestNamesOnly(call: string): string {
  if (/^(?:headers|(?:add|set)?Header|setRequestHeader)\b/i.test(call)) return "null";
  if (
    /^(?:params|searchParams|formData|(?:add|set)(?:Encoded)?QueryParameter|addFormDataPart)\b/i.test(
      call,
    )
  ) {
    const name = /\(\s*["']([\w.[\]-]+)["']\s*,/.exec(call)?.[1];
    return name ? "params.get(" + JSON.stringify(name) + ")" : "null";
  }
  const keys = [...parameterNames(withoutStringValues(call))];
  return "JSON.stringify({" + keys.map((name) => JSON.stringify(name) + ":0").join(",") + "})";
}

function withoutPayloadValues(text: string, keepParameterNames: boolean): string {
  const fields = new RegExp(PAYLOAD_FIELD.source + "|\\b" + DATA_CALL.source, "gi");
  const pieces: string[] = [];
  let previous = 0;
  for (let match = fields.exec(text); match; match = fields.exec(text)) {
    const property = /[:：=]/.test(match[0]);
    const start = property ? fields.lastIndex : match.index;
    const call = DATA_PREFIX.exec(text.slice(start));
    let end: number;
    let replacement = "[redacted]";
    if (call) {
      end = expressionEnd(text, start + call[0].length - 1);
      // 保留参数名，避免把正文、请求头或查询值中的 URL 误认为资源。
      if (keepParameterNames) replacement = requestNamesOnly(text.slice(start, end));
    } else if (/^[{[("'\x60]/.test(text.slice(start, start + 1))) {
      end = expressionEnd(text, start);
    } else {
      const newline = text.indexOf("\n", start);
      end = newline < 0 ? text.length : newline;
    }
    pieces.push(text.slice(previous, start), replacement);
    fields.lastIndex = end;
    previous = end;
  }
  pieces.push(text.slice(previous));
  return pieces.join("");
}

function objectNames(code: string): string[] {
  const names: string[] = [];
  for (const match of code.matchAll(/(?:[{,])\s*["']?([a-z_$][\w$.-]*)["']?\s*(?=[:,}])/gi))
    names.push(match[1]!);
  return names;
}

function withoutSetterValues(text: string): string {
  const setters = /\b(?:put|setProperty|setItem)\s*\(\s*["'][\w.-]+["']\s*,/gi;
  const pieces: string[] = [];
  let previous = 0;
  for (let match = setters.exec(text); match; match = setters.exec(text)) {
    const end = expressionEnd(text, match.index + match[0].indexOf("("));
    pieces.push(text.slice(previous, setters.lastIndex), "null)");
    previous = setters.lastIndex = end;
  }
  return pieces.join("") + text.slice(previous);
}

function withoutAxiosValues(text: string): string {
  const calls = /\baxios\.(get|head|post|put|patch|delete|options)\s*\(/gi;
  const pieces: string[] = [];
  let previous = 0;
  for (let match = calls.exec(text); match; match = calls.exec(text)) {
    const open = calls.lastIndex - 1;
    const afterComma = expressionEnd(text, open, true);
    if (text[afterComma - 1] !== ",") continue;
    const end = expressionEnd(text, open);
    const args = withoutStringValues(text.slice(afterComma, end - 1).trimStart());
    const names = new Set<string>();
    if (/^(?:post|put|patch)$/i.test(match[1]!) && args.startsWith("{"))
      for (const name of objectNames(args.slice(0, expressionEnd(args, 0)))) names.add(name);
    for (const field of args.matchAll(/\bparams\s*:\s*\{/g)) {
      const start = field.index + field[0].length - 1;
      for (const name of objectNames(args.slice(start, expressionEnd(args, start))))
        names.add(name);
    }
    // axios 的请求体和配置对象可能把正文值、查询值或头部值写成 URL。
    const fields = [...names].map((name) => JSON.stringify(name) + ":0").join(",");
    pieces.push(
      text.slice(previous, afterComma),
      "{params: JSON.stringify({" + fields + "})})",
    );
    previous = calls.lastIndex = end;
  }
  return pieces.join("") + text.slice(previous);
}

export function discoveryText(text: string): string {
  // 配置值本身可能形似脚本路径或 URL。先去除值，再识别资产。
  return withoutPayloadValues(
    withoutAxiosValues(withoutSetterValues(withoutConfigValues(text.replace(PRIVATE_HEADER, "")))),
    true,
  );
}

export function redactCoverageNote(text: string, domains: readonly DomainCoverage[] = []): string {
  // 先删除整段请求头和正文，再处理 URL 与独立赋值，避免带空格的值残留。
  const note = withoutConfigValues(text.replace(PRIVATE_HEADER, "$1: [redacted]")).replace(
    /((?:\b(?:request|response)\s+)?\bbody|\bpayload|\bheaders|\bdata|响应正文|响应体|请求正文|请求体)\s*[:：=][^\r\n]*/gi,
    "$1: [redacted]",
  );
  return withoutPayloadValues(note, false)
    .replace(/[{[]\s*["'][\s\S]*/g, "[redacted]")
    .replace(/<(?:!doctype|html|body|pre|script)\b[\s\S]*/gi, "[redacted]")
    .replace(
      /(["'][\w.-]+["']\s*:\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}\]]+)/g,
      "$1[redacted]",
    )
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;"']+/gi, "[redacted]")
    .replace(URL_TOKEN, (value) => {
      const token = cleanToken(value);
      const hasScheme = /^https?:\/\//i.test(token);
      if (!hasScheme && !token.includes("/")) return value;
      const url = httpUrl(hasScheme ? token : "https://" + token);
      if (!url) return "[URL]";
      const address = displayCoverageUrl(url, domains);
      return (hasScheme ? address : address.slice("https://".length)) + value.slice(token.length);
    })
    .replace(
      /(^|[\s("'\x60])(\/(?!\/)[^\s"'\x60<>，。；、：（）]*)/g,
      (_match, prefix: string, value: string) => {
        const token = cleanToken(value);
        const path = token.split(/[?#]/, 1)[0]!;
        return prefix + displayCoveragePath(path, domains) + value.slice(token.length);
      },
    )
    .replace(
      /([\w.[\]-]+)\s*=\s*(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|[^\s&,;'"<>]+)/g,
      "$1=[redacted]",
    )
    .replace(/\s+/g, " ")
    .trim();
}

export function observeText(
  text: string,
  source: URL | undefined,
  add: AddReference,
  fallback?: URL,
  targetRoots?: ReadonlySet<string>,
  passiveMode: false | "script" | "config" | "html" = false,
  sourceKind?: ArtifactSourceKind,
  includeLocalDetails = false,
): void {
  const passiveScript = passiveMode === "script";
  const intelClues =
    passiveMode === "script" || passiveMode === "config"
      ? scriptConfigEntries(text, includeLocalDetails)
      : passiveMode === "html" && /<script\b/i.test(text)
        ? inlineScriptConfigEntries(text, includeLocalDetails)
        : undefined;
  text = discoveryText(text);
  const references = absoluteReferences(text).filter(
    ({ index }) => !sourceKind || /^https?:\/\//i.test(text.slice(index, index + 8)),
  );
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
  if (sourceKind === "decompiled" && base) {
    let classPath = "";
    for (const match of text.matchAll(
      /@(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|RequestMapping|GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|Path)\s*\(\s*(?:(?:value|path)\s*=\s*)?["']([^"'\r\n]+)["']([^)]*)\)/gi,
    )) {
      const name = match[1]!.toUpperCase();
      const literal = match[2]!;
      const tail = text.slice(match.index + match[0].length);
      const after = tail.split(/[;{}]|\r?\n\s*\r?\n/, 1)[0]!;
      const classMapping =
        (name === "PATH" || name.endsWith("MAPPING")) && /\b(?:class|interface)\s+\w+/.test(after);
      if (classMapping) {
        classPath = literal.replace(/\/$/, "");
        callArguments.add(match.index + match[0].indexOf(literal));
        continue;
      }
      const jaxVerb =
        name === "PATH"
          ? (/@(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s*$/.exec(
              text.slice(Math.max(0, match.index - 60), match.index),
            ) ?? /^\s*@(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\b/.exec(tail))?.[1]
          : undefined;
      if (name === "PATH" && !jaxVerb && !literal.includes("/")) continue;
      if (/[\\\s$]|^\/\//.test(literal)) continue;
      const address =
        classPath && (name === "PATH" || name.endsWith("MAPPING"))
          ? classPath + "/" + literal.replace(/^\//, "")
          : literal;
      const url = httpUrl(address, new URL("/", base));
      if (!url) continue;
      const method =
        name === "REQUESTMAPPING"
          ? (match[3]?.match(/RequestMethod\.(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\b/)?.[1] ??
            "GET")
          : name === "PATH"
            ? (jaxVerb ?? "GET")
            : name.replace(/MAPPING$/, "");
      const names = annotationParameters(after);
      add(method, url, names);
      callArguments.add(match.index + match[0].indexOf(literal));
    }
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
      /(?:\b(?:src|href)\s*=\s*|\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*))["']([^"'\s\\]+)["']/gi,
    )) {
      const url = httpUrl(match[1]!, base);
      if (url && isScript(url.pathname)) add("GET", url);
    }
    for (const match of text.matchAll(/\/\/[#@]\s*sourceMappingURL=([^\s"'<>]+)/g)) {
      const url = httpUrl(match[1]!, base);
      if (url && isScript(url.pathname)) add("GET", url);
    }
    if (passiveScript) {
      // 打包器的分块清单也可使用相对路径字符串数组。
      for (const match of text.matchAll(
        /(?:\[|,)\s*["']((?:(?:\.{0,2}\/)|(?:assets|static|chunks|bundles)\/)[^\s"'\\]+)["'](?=\s*[,\]])/gi,
      )) {
        const url = httpUrl(match[1]!, base);
        if (url && isScript(url.pathname)) add("GET", url);
      }
    }
  }
  if (sourceKind) return;
  const scripts = references.filter(({ url }) => isScript(url.pathname));
  const script =
    source && isScript(source.pathname)
      ? source
      : scripts.length === 1
        ? scripts[0]?.url
        : undefined;
  if (script) {
    add("GET", script, [...scriptParams, ...parameterNames(text)], {
      intelClues: source === script ? intelClues : undefined,
    });
  } else if (source && intelClues?.size) {
    add("GET", source, [], { intelClues });
  }
}
