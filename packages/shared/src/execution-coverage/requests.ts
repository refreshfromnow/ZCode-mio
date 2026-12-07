import type { CoverageToolCall } from "./types.js";
import { httpUrl } from "./assets.js";

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function decodeOutput(value: unknown): unknown {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

export interface RecordedRequest {
  method: string;
  url: URL;
  parameters: Map<string, string>;
  completed: boolean;
  status?: number;
  businessSuccess?: boolean;
}

const BUSINESS_FIELDS = ["errcode", "code", "error", "ok", "success"] as const;

function codeSucceeded(value: unknown, httpCodes: boolean): boolean | undefined {
  if (typeof value === "number" || (typeof value === "string" && /^-?\d+$/.test(value))) {
    const code = Number(value);
    if (Number.isFinite(code)) return code === 0 || (httpCodes && code >= 200 && code < 300);
  }
  if (typeof value === "string") {
    if (/^(?:ok|success)$/i.test(value)) return true;
    if (/^(?:err(?:or)?|fail(?:ed|ure)?|invalid)(?:$|[_:-])/i.test(value)) return false;
  }
  return undefined;
}

function businessSucceeded(body: unknown): boolean | undefined {
  if (Array.isArray(body)) return true;
  const data = record(body);
  if (!data) return;
  const states: boolean[] = [];
  for (const field of BUSINESS_FIELDS) {
    if (!Object.hasOwn(data, field)) continue;
    const value = data[field];
    if (field === "error") {
      const present =
        value && typeof value === "object"
          ? Object.keys(value).length > 0
          : typeof value === "string"
            ? value.trim().length > 0
            : Boolean(value);
      states.push(!present);
    } else if (field === "errcode" || field === "code") {
      const success = codeSucceeded(value, field === "code");
      if (success !== undefined) states.push(success);
    } else if (typeof value === "boolean") states.push(value);
  }
  if (states.length) return states.every(Boolean);
  // 普通 JSON 对象可与含明确错误的正文配对。未识别的状态值不作为成功记录。
  return BUSINESS_FIELDS.some((field) => Object.hasOwn(data, field)) ? undefined : true;
}

function responseOutcome(output: unknown): Pick<RecordedRequest, "status" | "businessSuccess"> {
  const envelope = record(output);
  const status = typeof envelope?.status === "number" ? envelope.status : envelope?.statusCode;
  let body = envelope?.body ?? envelope?.stdout ?? envelope?.result;
  if (body === undefined) {
    // 传输层的成功状态不能替代缺失的 JSON 正文。
    body = !envelope
      ? output
      : BUSINESS_FIELDS.some((field) => Object.hasOwn(envelope, field))
        ? envelope
        : envelope.data;
  }
  let headerStatus: number | undefined;
  if (typeof body === "string") {
    let text = body.trimStart();
    let header: RegExpExecArray | null;
    while ((header = /^HTTP\/[\d.]+[ \t]+(\d{3})\b/i.exec(text))) {
      headerStatus = Number(header[1]);
      const separator = /\r?\n\r?\n/.exec(text);
      text = separator ? text.slice(separator.index + separator[0].length).trimStart() : "";
    }
    body = decodeOutput(text);
  }
  return {
    status: typeof status === "number" ? status : headerStatus,
    businessSuccess: businessSucceeded(body),
  };
}

function collectParams(
  parameters: Map<string, string>,
  kind: string,
  values: URLSearchParams,
): void {
  for (const name of new Set(values.keys())) {
    parameters.set(`${kind}:${name}`, JSON.stringify(values.getAll(name)));
  }
}

const DISPLAY_COMMANDS = new Set(["head", "tail", "jq", "grep", "rg", "cut", "sed", "tr", "wc"]);
const CURL_SWITCHES = new Set([
  "--silent",
  "--show-error",
  "--include",
  "--head",
  "--fail",
  "--location",
  "--verbose",
  "--insecure",
  "--globoff",
  "--compressed",
  "--http1.1",
  "--http2",
]);
const CURL_DISPLAY_AND_TRANSPORT_OPTIONS = new Set([
  "-H",
  "--header",
  "-A",
  "--user-agent",
  "-b",
  "--cookie",
  "-e",
  "--referer",
  "-w",
  "--write-out",
  "-o",
  "--output",
  "-m",
  "--max-time",
  "--connect-timeout",
  "--resolve",
  "-u",
  "--user",
]);
const CURL_BODY_OPTIONS = new Set(["-d", "--data", "--data-raw", "--data-urlencode", "--json"]);

/** 从历史字符串分词。带引号的竖线属于参数，命令间的竖线只允许连接显示工具。 */
function recordedCurlArguments(command: unknown): string[] | undefined {
  if (typeof command !== "string" || !/^[ \t]*curl(?:\.exe)?[ \t]/i.test(command)) return;
  if (/[\r\n\x60]|\$\(/.test(command)) return;
  const stages: string[][] = [[]];
  let stage = stages[0]!;
  let word: string | undefined;
  const lexer = /[ \t]+|\||'([^']*)'|"((?:\\.|[^"\\])*)"|\\(.)|([^\s'"\\|&;()<>#]+)/gy;
  let cursor = 0;
  while (cursor < command.length) {
    const token = lexer.exec(command);
    if (!token) return;
    cursor = lexer.lastIndex;
    const delimiter = token[0];
    if (delimiter === "|" || /^[ \t]/.test(delimiter)) {
      if (word !== undefined) stage.push(word);
      word = undefined;
      if (delimiter === "|") {
        if (!stage.length) return;
        stage = [];
        stages.push(stage);
      }
    } else {
      const literal = token[1] ?? token[2]?.replace(/\\(["\\$])/g, "$1") ?? token[3] ?? token[4]!;
      word = (word ?? "") + literal;
    }
  }
  if (word !== undefined) stage.push(word);
  if (stages.slice(1).some(([program]) => !program || !DISPLAY_COMMANDS.has(program))) return;
  return stages[0]!.slice(1);
}

function literalCurl(command: unknown): { url: URL; method: string; body?: string } | undefined {
  const args = recordedCurlArguments(command);
  if (!args) return;
  let url: URL | undefined;
  let method: string | undefined;
  let body: string | undefined;
  let head = false;
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    let option = "--url";
    let value: string | undefined = token;
    if (token.startsWith("--")) {
      const match = /^(--[\w.-]+)(?:=(.*))?$/.exec(token);
      if (!match) return;
      option = match[1]!;
      value = match[2];
      if (CURL_SWITCHES.has(option)) {
        if (value !== undefined) return;
        head ||= option === "--head";
        continue;
      }
    } else if (token.startsWith("-")) {
      const match = /^-([sSfiLvIkg46]*)(?:([XHdAbewomu])(.*))?$/.exec(token);
      if (!match || token === "-") return;
      head ||= match[1]!.includes("I");
      if (!match[2]) continue;
      option = "-" + match[2];
      value = match[3] || undefined;
    }
    value ??= args[++i];
    if (value === undefined) return;
    if (CURL_DISPLAY_AND_TRANSPORT_OPTIONS.has(option)) continue;
    if (/\$(?:[\w{*@#?!-])/.test(value)) return;
    if (option === "--url") {
      if (url || !/^https?:\/\//i.test(value)) return;
      url = httpUrl(value);
      if (!url) return;
    } else if (option === "-X" || option === "--request") {
      method = value.toUpperCase();
    } else if (CURL_BODY_OPTIONS.has(option)) {
      if (value.startsWith("@")) return;
      body = body === undefined ? value : `${body}&${value}`;
    } else return;
  }
  method ??= head ? "HEAD" : body === undefined ? "GET" : "POST";
  if (url && /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method))
    return { url, method, body };
}

export function requestFromCall(
  call: CoverageToolCall,
  output: unknown,
): RecordedRequest | undefined {
  const input = record(call.input);
  if (!input) return;
  let request: { url: URL; method: string; body?: string } | undefined;
  if (call.toolName === "WebFetch" || /^(?:mcp__[\w-]+__)?browser_navigate$/.test(call.toolName)) {
    const url = typeof input.url === "string" ? httpUrl(input.url) : undefined;
    if (url) request = { url, method: "GET" };
  } else if (call.toolName === "Bash") {
    request = literalCurl(input.command);
  }
  if (!request) return;
  const parameters = new Map<string, string>();
  collectParams(parameters, "query", request.url.searchParams);
  if (request.body) {
    const body = record(decodeOutput(request.body));
    if (body) {
      for (const [name, value] of Object.entries(body))
        parameters.set(`body:${name}`, JSON.stringify(value));
    } else if (request.body.includes("="))
      collectParams(parameters, "body", new URLSearchParams(request.body));
  }
  const result = record(output);
  const shellFinished =
    call.toolName !== "Bash" ||
    ((result?.status === undefined ||
      result.status === "completed" ||
      typeof result.status === "number") &&
      (result?.exitCode === undefined || result.exitCode === 0) &&
      !result?.interrupted &&
      !result?.timedOut &&
      !result?.cancelled &&
      !result?.backgroundTaskId &&
      input.run_in_background !== true);
  return {
    url: request.url,
    method: request.method,
    parameters,
    ...responseOutcome(output),
    completed: call.status === "completed" && shellFinished && result?.isError !== true,
  };
}

function hasSingleParameterChange(
  successes: RecordedRequest[],
  rejections: RecordedRequest[],
): boolean {
  if (!successes.length || !rejections.length) return false;
  for (const accepted of successes) {
    for (const rejected of rejections) {
      let differences = 0;
      for (const name of new Set([...accepted.parameters.keys(), ...rejected.parameters.keys()])) {
        if (accepted.parameters.get(name) !== rejected.parameters.get(name) && ++differences > 1)
          break;
      }
      if (differences === 1) return true;
    }
  }
  return false;
}

export function boundaryPairRecorded(requests: readonly RecordedRequest[]): boolean {
  const httpSuccess = requests.filter(
    ({ status }) => status !== undefined && status >= 200 && status < 300,
  );
  const httpRejection = requests.filter(({ status }) => status === 400 || status === 422);
  return (
    hasSingleParameterChange(httpSuccess, httpRejection) ||
    hasSingleParameterChange(
      httpSuccess.filter(({ businessSuccess }) => businessSuccess === true),
      httpSuccess.filter(({ businessSuccess }) => businessSuccess === false),
    )
  );
}
