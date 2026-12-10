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

/** Reconstruct a Bash result from the fields preserved in a native transcript or V4 row. */
export function recordedBashOutput(
  text: string,
  options: {
    execution?: Readonly<Record<string, unknown>>;
    display?: { output: string; truncated: boolean };
    truncated?: boolean;
  } = {},
): Record<string, unknown> {
  const { display } = options;
  let terminal = options.execution;
  let stdout = display?.output ?? text;
  // 旧记录可把结果对象序列化到 text。与独立的显示正文核对后，分别读取退出状态和标准输出。
  if (display && !options.truncated) {
    const envelope = record(decodeOutput(text));
    if (
      typeof envelope?.stdout === "string" &&
      (envelope.stderr === undefined || typeof envelope.stderr === "string")
    ) {
      const streams = [envelope.stdout, envelope.stderr].filter(Boolean).join("\n");
      if (streams === display.output) {
        terminal ??= envelope;
        stdout = envelope.stdout;
      }
    }
  }
  return {
    stdout,
    status: terminal?.status,
    exitCode: terminal?.exitCode,
    interrupted: terminal?.interrupted,
    timedOut: terminal?.timedOut,
    cancelled: terminal?.cancelled,
    backgroundTaskId: terminal?.backgroundTaskId,
    isError: terminal?.isError,
    stdoutTruncated:
      display?.truncated === true ||
      options.truncated === true ||
      terminal?.stdoutTruncated === true ||
      terminal?.stderrTruncated === true,
  };
}

export interface RecordedRequest {
  method: string;
  url: URL;
  rawPath?: string;
  body?: string;
  parameters: Set<string>;
  completed: boolean;
  status?: number;
  responsePreview?: string;
}

export interface TranscriptVisit {
  request: RecordedRequest;
  numericStatus: boolean;
  pathStatus?: boolean;
  headersOnly?: boolean;
  discardsBody?: boolean;
}

export function responseOutcome(output: unknown): Pick<RecordedRequest, "status"> {
  const envelope = record(output);
  const status = typeof envelope?.status === "number" ? envelope.status : envelope?.statusCode;
  if (typeof status === "number") return { status };
  const body = envelope?.body ?? envelope?.stdout ?? envelope?.result ?? output;
  let text = typeof body === "string" ? body.trimStart() : "";
  let headerStatus: number | undefined;
  let header: RegExpExecArray | null;
  while ((header = /^HTTP\/[\d.]+[ \t]+(\d{3})\b/i.exec(text))) {
    headerStatus = Number(header[1]);
    const separator = /\r?\n\r?\n/.exec(text);
    text = separator ? text.slice(separator.index + separator[0].length).trimStart() : "";
  }
  return { status: headerStatus };
}

export function trimPreview(value: unknown, limit = 240): string | undefined {
  let raw: string | undefined;
  if (typeof value === "string") raw = value;
  else if (value && typeof value === "object") {
    const data = record(value);
    const candidate = data?.stdout ?? data?.body ?? data?.result ?? data?.content ?? data?.text;
    if (typeof candidate === "string") raw = candidate;
    else if (candidate !== undefined) {
      try {
        raw = JSON.stringify(candidate);
      } catch {
        raw = undefined;
      }
    }
  }
  if (!raw) return undefined;
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return undefined;
  return compact.length > limit ? compact.slice(0, limit - 1) + "…" : compact;
}

export function collectParams(parameters: Set<string>, values: URLSearchParams): void {
  for (const name of values.keys()) parameters.add(name);
}

const DISPLAY_COMMANDS = new Set(["head", "tail", "jq", "grep", "rg", "cut", "sed", "tr", "wc"]);

function transcriptDisplay([program, ...args]: string[]): boolean {
  switch (program) {
    case "python":
    case "python3":
      return (
        args[0] === "-m" &&
        args[1] === "json.tool" &&
        args
          .slice(2)
          .every((arg) => ["--sort-keys", "--no-ensure-ascii", "--compact"].includes(arg))
      );
    case "awk":
      return args.length === 1 && /^\s*\{\s*print(?:\s+\$\d+)?\s*\}\s*$/.test(args[0]!);
    case "jq":
      return args.length === 1 && args[0] === ".";
    case "head":
    case "tail":
      return !args.length || /^-[cn] ?\d+$/.test(args.join(" "));
    case "sort":
    case "uniq":
      return args.every((arg) => /^-[fnru]+$/.test(arg));
    case "tee":
      return args.every((arg) => arg === "-a" || (/^[\w./-]+$/.test(arg) && !arg.startsWith("-")));
    default:
      return false;
  }
}
const CURL_SWITCHES = new Set([
  "--silent",
  "--show-error",
  "--include",
  "--head",
  "--get",
  "--fail",
  "--location",
  "--verbose",
  "--insecure",
  "--globoff",
  "--compressed",
  "--path-as-is",
  "--http1.0",
  "--http1.1",
  "--http2",
]);
const CURL_DISPLAY_AND_TRANSPORT_OPTIONS = new Set([
  "-H",
  "--header",
  "-D",
  "--dump-header",
  "-A",
  "--user-agent",
  "-b",
  "--cookie",
  "-c",
  "--cookie-jar",
  "-e",
  "--referer",
  "-w",
  "--write-out",
  "-o",
  "--output",
  "-m",
  "--max-time",
  "--connect-timeout",
  "--max-redirs",
  "--connect-to",
  "-x",
  "--proxy",
  "--resolve",
  "-u",
  "--user",
]);
const CURL_BODY_OPTIONS = new Set([
  "-d",
  "--data",
  "--data-raw",
  "--data-urlencode",
  "--data-binary",
  "--json",
]);

/** 分隔符只在引号外生效。管道沿用单请求的显示工具规则，批次中每条命令均须为 curl。 */
function recordedCurlArguments(
  command: unknown,
  transcript = false,
): { args: string[][]; lastChain: number } | undefined {
  if (typeof command !== "string" || !/^[ \t]*curl(?:\.exe)?[ \t]/i.test(command)) return;
  if (/[\x60]|\$\(/.test(command)) return;
  const script = command.trimEnd();
  let stages: string[][] = [[]];
  const commands = [stages];
  let lastChain = 0;
  let stage = stages[0]!;
  let word: string | undefined;
  const lexer =
    /[ \t]+|&&(?:[ \t]*\r?\n)*|(?:\r?\n[ \t]*)+|\||2>(?:&1|\/dev\/null)(?=[ \t|\r\n]|&&|$)|'([^'\r\n]*)'|"((?:\\.|[^"\\\r\n])*)"|\\(.)|([^\s'"\\|&;()<>#]+)/gy;
  let cursor = 0;
  while (cursor < script.length) {
    const token = lexer.exec(script);
    if (!token) return;
    cursor = lexer.lastIndex;
    const delimiter = token[0];
    if (delimiter === "2>&1" || delimiter === "2>/dev/null") {
      // 只略过 curl 参数间独立的 stderr 重定向，引号中的相同文本仍是参数。
      if (word !== undefined || stages.length !== 1) return;
    } else if (/^[\s|&]/.test(delimiter)) {
      if (word !== undefined) stage.push(word);
      word = undefined;
      if (!/^[ \t]/.test(delimiter)) {
        if (!stage.length) return;
        stage = [];
        if (delimiter === "|") stages.push(stage);
        else {
          stages = [stage];
          if (!delimiter.startsWith("&&")) lastChain = commands.length;
          commands.push(stages);
        }
      }
    } else {
      const literal = token[1] ?? token[2]?.replace(/\\(["\\$])/g, "$1") ?? token[3] ?? token[4]!;
      word = (word ?? "") + literal;
    }
  }
  if (word !== undefined) stage.push(word);
  for (const [curl, ...pipes] of commands) {
    if (!/^curl(?:\.exe)?$/i.test(curl?.[0] ?? "")) return;
    if (
      pipes.length &&
      (commands.length > 1 ||
        pipes.some((pipe) =>
          transcript ? !transcriptDisplay(pipe) : !pipe[0] || !DISPLAY_COMMANDS.has(pipe[0]),
        ))
    )
      return;
  }
  return { args: commands.map(([curl]) => curl!.slice(1)), lastChain };
}

interface LiteralRequest {
  url: URL;
  method: string;
  rawPath?: string;
  body?: string;
  headersOnly?: boolean;
  writeOut?: string;
  discardsBody?: boolean;
}

function literalCurl(args: string[]): LiteralRequest | undefined {
  let url: URL | undefined;
  let rawPath: string | undefined;
  let pathAsIs = false;
  let method: string | undefined;
  let body: string | undefined;
  let head = false;
  let get = false;
  let plainOutput = true;
  let writeOut: string | undefined;
  let discardsBody = false;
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
        get ||= option === "--get";
        pathAsIs ||= option === "--path-as-is";
        if (option === "--location") plainOutput = false;
        continue;
      }
    } else if (token.startsWith("-")) {
      const match = /^-([sSfiLvIkgG46]*)(?:([XHdAbewomucDx])(.*))?$/.exec(token);
      if (!match || token === "-") return;
      head ||= match[1]!.includes("I");
      get ||= match[1]!.includes("G");
      if (match[1]!.includes("L")) plainOutput = false;
      if (!match[2]) continue;
      option = "-" + match[2];
      value = match[3] || undefined;
    }
    value ??= args[++i];
    if (value === undefined) return;
    if (CURL_DISPLAY_AND_TRANSPORT_OPTIONS.has(option)) {
      if (option === "-w" || option === "--write-out") writeOut = value;
      if (option === "-o" || option === "--output")
        discardsBody = /^(?:\/dev\/null|NUL)$/i.test(value);
      if (
        ["-D", "--dump-header", "-w", "--write-out", "-o", "--output", "-x", "--proxy"].includes(
          option,
        )
      )
        plainOutput = false;
      continue;
    }
    if (/\$(?:[\w{*@#?!-])/.test(value)) return;
    if (option === "--url") {
      if (url || !/^https?:\/\//i.test(value)) return;
      url = httpUrl(value);
      if (!url) return;
      // URL 会规范化点路径段，历史命令指定 path-as-is 时须保留实际请求的路径。
      rawPath = /^https?:\/\/[^/?#]*(\/[^?#]*)/i.exec(value)?.[1];
    } else if (option === "-X" || option === "--request") {
      method = value.toUpperCase();
    } else if (CURL_BODY_OPTIONS.has(option)) {
      if (value.startsWith("@") || (option === "--data-urlencode" && /^[^=@]+@/.test(value)))
        return;
      if (option === "--data-urlencode") {
        // curl 对选项值整体编码，值中的 & 属于同一个参数。
        const equals = value.indexOf("=");
        value =
          equals < 0
            ? encodeURIComponent(value.toWellFormed())
            : value.slice(0, equals + 1) +
              encodeURIComponent(value.slice(equals + 1).toWellFormed());
      }
      body = body === undefined ? value : `${body}&${value}`;
    } else return;
  }
  if (url && get && body !== undefined) {
    if (body.split("&").some((field) => !field.includes("="))) return;
    for (const [name, value] of new URLSearchParams(body)) url.searchParams.append(name, value);
    body = undefined;
  }
  method ??= head ? "HEAD" : body === undefined ? "GET" : "POST";
  if (url && /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method))
    return {
      url,
      method,
      rawPath: pathAsIs ? rawPath : undefined,
      body,
      headersOnly: head && method === "HEAD" && plainOutput,
      writeOut,
      discardsBody,
    };
}

function requestParameters(request: LiteralRequest): Set<string> {
  const parameters = new Set(request.url.searchParams.keys());
  if (request.body) {
    const body = record(decodeOutput(request.body));
    if (body) {
      for (const name of Object.keys(body)) parameters.add(name);
    } else if (request.body.includes("="))
      collectParams(parameters, new URLSearchParams(request.body));
  }
  return parameters;
}

export function transcriptCurl(command: string): TranscriptVisit | undefined {
  const parsed = recordedCurlArguments(command, true);
  if (parsed?.args.length !== 1) return;
  const request = literalCurl(parsed.args[0]!);
  if (!request) return;
  const numericStatus =
    request.writeOut !== undefined &&
    /^%\{(?:http_code|response_code)\}(?:\\n)?$/.test(request.writeOut);
  const pathStatus =
    request.writeOut !== undefined &&
    !numericStatus &&
    (/^(?:\/[^\s]*|https?:\/\/\S+)(?:\s+|:\s*|->\s*)%\{(?:http_code|response_code)\}(?:\\n)?$/.test(
      request.writeOut.trim(),
    ) ||
      /^%\{(?:http_code|response_code)\}(?:\s+|:\s*|->\s*)(?:\/[^\s]*|https?:\/\/\S+)(?:\\n)?$/.test(
        request.writeOut.trim(),
      ));
  if (request.writeOut !== undefined && !numericStatus && !pathStatus) return;
  return {
    numericStatus: numericStatus && !command.includes("|"),
    pathStatus: pathStatus && !command.includes("|"),
    headersOnly: request.headersOnly,
    discardsBody: request.discardsBody,
    request: {
      method: request.method,
      url: request.url,
      rawPath: request.rawPath,
      ...(request.body ? { body: trimPreview(request.body, 300) } : {}),
      parameters: requestParameters(request),
      completed: false,
    },
  };
}

export function isHeadResponse(block: string): boolean {
  return (
    /^HTTP\/\d+(?:\.\d+)?[ \t]+[2-5]\d\d\b[^\r\n]*(?:\r?\n[\w-]+:[^\r\n]*)*$/i.test(block) &&
    !/^HTTP\/[\d.]+[ \t]+200[ \t]+Connection established(?:\r?\n|$)/i.test(block)
  );
}

function hasSeparateHeadResponses(
  requests: LiteralRequest[],
  result: Record<string, unknown> | undefined,
): boolean {
  if (!requests.every((request) => request.headersOnly) || typeof result?.stdout !== "string")
    return false;
  const blocks = result.stdout.trim().split(/\r?\n\r?\n/);
  return blocks.length === requests.length && blocks.every(isHeadResponse);
}

export function requestsFromCall(call: CoverageToolCall, output: unknown): RecordedRequest[] {
  const input = record(call.input);
  if (!input) return [];
  const result = record(output);
  let completed =
    call.status === "completed" &&
    result?.isError !== true &&
    !result?.interrupted &&
    !result?.timedOut &&
    !result?.cancelled &&
    !result?.backgroundTaskId;
  let firstConfirmed = 0;
  const requests: LiteralRequest[] = [];
  if (call.toolName === "WebFetch" || /^(?:mcp__[\w-]+__)?browser_navigate$/.test(call.toolName)) {
    const url = typeof input.url === "string" ? httpUrl(input.url) : undefined;
    const method =
      typeof input.method === "string" && /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/i.test(input.method)
        ? input.method.toUpperCase()
        : "GET";
    const body =
      typeof input.body === "string"
        ? input.body
        : input.body && typeof input.body === "object"
          ? JSON.stringify(input.body)
          : undefined;
    if (url) requests.push({ url, method, ...(body ? { body } : {}) });
  } else if (call.toolName === "Bash") {
    const commands = recordedCurlArguments(input.command);
    if (!commands) return [];
    for (const args of commands.args) {
      const literal = literalCurl(args);
      if (!literal) return [];
      requests.push(literal);
    }
    completed &&=
      (result?.status === undefined ||
        result.status === "completed" ||
        typeof result.status === "number") &&
      (result?.exitCode === 0 || (requests.length === 1 && result?.exitCode === undefined)) &&
      (requests.length === 1 || (!result?.stdoutTruncated && !result?.stderrTruncated)) &&
      input.run_in_background !== true;
    // 独立换行只返回最后一条命令的退出码。只输出响应头且各请求均有独立响应头时，可逐项确认。
    if (completed && commands.lastChain && !hasSeparateHeadResponses(requests, result))
      firstConfirmed = commands.lastChain;
  }
  // 批次共用输出时，状态码须由 transcript 中可逐项归属的响应提供。
  const outcome = requests.length === 1 ? responseOutcome(output) : {};
  const preview = requests.length === 1 ? trimPreview(output) : undefined;
  return requests.map((request, index) => ({
    url: request.url,
    method: request.method,
    rawPath: request.rawPath,
    ...(request.body ? { body: trimPreview(request.body, 300) } : {}),
    parameters: requestParameters(request),
    completed: completed && index >= firstConfirmed,
    ...(preview ? { responsePreview: preview } : {}),
    ...outcome,
  }));
}

export function bashDiscoveryText(call: CoverageToolCall): string | undefined {
  const command = call.toolName === "Bash" && record(call.input)?.command;
  if (typeof command !== "string") return;
  // 脚本只用于发现地址。自定义头、Cookie、代理、正文和文件选项的值可能恰好看似站点地址。
  return command.replace(
    /(?:^|(?<=\s))(?:--(?:header|cookie(?:-jar)?|user(?:-agent)?|referer|write-out|output|dump-header|max-time|connect-timeout|max-redirs|connect-to|resolve|proxy|data(?:-raw|-urlencode|-binary)?|json)(?:=|[ \t]+)|-[sSfiLvIkgG46]*[HAbewomucDxd][ \t]*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s;&|]+)/g,
    " ",
  );
}
