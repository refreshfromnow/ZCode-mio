import { httpUrl } from "./assets.js";
import { collectParams, type RecordedRequest, type TranscriptVisit } from "./requests.js";

const methods = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i;

/** Split literal arguments without evaluating the shell or the recorded program. */
export function literalWords(text: string): string[] | undefined {
  const word = /[ \t]+|'([^']*)'|"((?:\\["\\]|[^"\\])*)"|([^\s"'\\;&|<>()\x60]+)/gy;
  const words: string[] = [];
  let part: string | undefined;
  while (word.lastIndex < text.length) {
    const match = word.exec(text);
    if (!match) return;
    if (/^[ \t]/.test(match[0])) {
      if (part !== undefined) words.push(part);
      part = undefined;
    } else {
      part = (part ?? "") + (match[1] ?? match[2]?.replace(/\\(["\\])/g, "$1") ?? match[3]);
    }
  }
  if (part !== undefined) words.push(part);
  return words;
}

function request(method: string, address: string): RecordedRequest | undefined {
  if (!/^https?:\/\//i.test(address) || /[\s$\\{}]/.test(address) || !methods.test(method)) return;
  const url = httpUrl(address);
  if (!url) return;
  const parameters = new Map<string, string>();
  collectParams(parameters, "query", url.searchParams);
  return { url, method: method.toUpperCase(), completed: false, parameters };
}

export function cliRequest(command: string): RecordedRequest | undefined {
  const words = literalWords(command);
  if (!words) return;
  const [program, ...args] = words;
  const urls = args.filter((arg) => /^https?:\/\//i.test(arg));
  if (urls.length !== 1) return;
  const url = urls[0]!;
  const options = args.filter((arg) => arg !== url);
  if (program === "wget") {
    const flags = options.join(" ");
    if (/^(?:(?:-qO-|-O ?-|-q|-S|--server-response|--quiet)(?: |$))*$/.test(flags))
      return request("GET", url);
  } else if (program === "httpx") {
    if (options.every((arg) => ["-u", "-sc", "-status-code", "-silent"].includes(arg)))
      return request("GET", url);
  } else if (program === "http" || program === "xh") {
    const explicitMethods = options.filter((word) => methods.test(word));
    if (explicitMethods.length > 1) return;
    let method = explicitMethods[0] ?? "GET";
    const parameters = new Map<string, string>();
    const query = new URLSearchParams();
    for (const arg of options) {
      if (
        arg === explicitMethods[0] ||
        /^(?:--headers|--body|--verbose|-[bhv]+)$/.test(arg) ||
        /^[\w-]+:(?!=)/.test(arg)
      )
        continue;
      const field = /^([\w.[\]-]+)(==|:=|=)(.*)$/.exec(arg);
      if (!field) return;
      if (field[2] === "==") query.append(field[1]!, field[3]!);
      else {
        if (!explicitMethods.length) method = "POST";
        try {
          const value = field[2] === ":=" ? (JSON.parse(field[3]!) as unknown) : field[3];
          parameters.set("body:" + field[1], JSON.stringify(value));
        } catch {
          return;
        }
      }
    }
    const result = request(method, url);
    if (result) {
      for (const [name, value] of query) result.url.searchParams.append(name, value);
      collectParams(result.parameters, "query", result.url.searchParams);
      for (const [key, value] of parameters) result.parameters.set(key, value);
    }
    return result;
  }
  return undefined;
}

function pythonOptions(text: string, result: RecordedRequest): boolean {
  const keyword =
    /\s*,\s*(?:(?:(timeout)\s*=\s*\d+(?:\.\d+)?|(verify|allow_redirects|follow_redirects)\s*=\s*(?:True|False)|(headers|context)\s*=\s*[A-Za-z_]\w*)|(headers|params|data|json)\s*=\s*\{([^{}]*)\})\s*/gy;
  const field =
    /\s*(?:"([\w.[\]-]+)"|'([\w.[\]-]+)')\s*:\s*(?:"([^"\\]*)"|'([^'\\]*)'|(-?\d+(?:\.\d+)?|True|False|None))\s*(?:,|$)/gy;
  while (keyword.lastIndex < text.length) {
    const option = keyword.exec(text);
    if (!option) return false;
    if (option[1] || option[2] || option[3]) continue;
    const fields = option[5]!.trim();
    field.lastIndex = 0;
    while (field.lastIndex < fields.length) {
      const pair = field.exec(fields);
      if (!pair) return false;
      if (option[4] === "headers") continue;
      const name = (pair[1] ?? pair[2])!;
      const textValue = (pair[3] ?? pair[4] ?? pair[5])!;
      if (option[4] === "params") {
        if (pair[5] === "None") continue;
        result.url.searchParams.append(name, textValue);
      } else if (option[4] === "data") {
        if (pair[5] !== "None") result.parameters.set("body:" + name, JSON.stringify([textValue]));
      } else {
        let jsonValue: string | boolean | number | null = textValue;
        if (pair[5] === "None") jsonValue = null;
        else if (pair[5] === "True" || pair[5] === "False") jsonValue = pair[5] === "True";
        else if (pair[5]) {
          jsonValue = Number(pair[5]);
          if (!Number.isFinite(jsonValue)) return false;
        }
        result.parameters.set("body:" + name, JSON.stringify(jsonValue));
      }
    }
  }
  collectParams(result.parameters, "query", result.url.searchParams);
  return true;
}

interface PythonContext {
  strings: Map<string, string>;
  lists: Map<string, string[]>;
  sessions: Set<string>;
}

function parsePythonStringList(body: string): string[] | undefined {
  const items: string[] = [];
  const token = /\s*(?:"([^"\\\r\n]+)"|'([^'\\\r\n]+)')\s*(?:,|$)/gy;
  const trimmed = body.trim();
  if (!trimmed) return;
  while (token.lastIndex < trimmed.length) {
    const match = token.exec(trimmed);
    if (!match) return;
    const value = (match[1] ?? match[2])!;
    if (!/^(?:\/(?!\/)[\w./?=&%:-]*|https?:\/\/[^\s"'\\]+)$/i.test(value)) return;
    items.push(value);
  }
  return items.length ? items : undefined;
}

function splitPythonTopLevel(script: string): string[] {
  // 将多行字典/列表字面量合并为单行逻辑语句，保留 for 缩进块结构。
  const lines: string[] = [];
  let current = "";
  let depth = 0;
  for (const rawLine of script.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!current && !line.trim()) continue;
    current = current ? `${current}\n${line}` : line;
    let quote = "";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === "\\" && quote) {
        i++;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "#") break;
      else if (ch === "[" || ch === "{" || ch === "(") depth++;
      else if (ch === "]" || ch === "}" || ch === ")") depth = Math.max(0, depth - 1);
    }
    if (depth === 0) {
      lines.push(current);
      current = "";
    }
  }
  if (current) lines.push(current);
  // 展开顶层未缩进语句中用分号分隔的短指令（忽略引号内分号）。
  const statements: string[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) || line.includes("\n")) {
      statements.push(line);
      continue;
    }
    let start = 0;
    let quote = "";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === "\\" && quote) {
        i++;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === ";") {
        const segment = line.slice(start, i).trim();
        if (segment) statements.push(segment);
        start = i + 1;
      }
    }
    const tail = line.slice(start).trim();
    if (tail) statements.push(tail);
  }
  return statements;
}

function consumePythonSetup(statements: string[]): { context: PythonContext; rest: string[] } {
  const context: PythonContext = { strings: new Map(), lists: new Map(), sessions: new Set() };
  let index = 0;
  while (index < statements.length) {
    const stmt = statements[index]!.trim();
    if (
      /^import\s+[\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*$/.test(stmt) ||
      /^from\s+[\w.]+\s+import\s+[\w*]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w*]+(?:\s+as\s+\w+)?)*$/.test(
        stmt,
      ) ||
      /^(?:requests\.packages\.)?urllib3\.disable_warnings\([^)]*\)$/.test(stmt)
    ) {
      index++;
      continue;
    }
    const strAssign = /^([A-Za-z_]\w*)\s*=\s*(["'])(https?:\/\/[^"'\s\\]+)\2$/.exec(stmt);
    if (strAssign) {
      context.strings.set(strAssign[1]!, strAssign[3]!);
      index++;
      continue;
    }
    const listAssign = /^([A-Za-z_]\w*)\s*=\s*\[([\s\S]+)\]$/.exec(stmt);
    if (listAssign) {
      const parsed = parsePythonStringList(listAssign[2]!);
      if (!parsed) break;
      context.lists.set(listAssign[1]!, parsed);
      index++;
      continue;
    }
    const sessionAssign =
      /^([A-Za-z_]\w*)\s*=\s*(?:requests\.Session\(\)|httpx\.Client\([^()]*\))$/.exec(stmt);
    if (sessionAssign) {
      context.sessions.add(sessionAssign[1]!);
      index++;
      continue;
    }
    if (
      /^[A-Za-z_]\w*\s*=\s*\{[^{}]*\}$/.test(stmt) ||
      /^[A-Za-z_]\w*\.(?:verify\s*=\s*(?:True|False)|headers\.update\(\{[^{}]*\}\))$/.test(stmt) ||
      /^[A-Za-z_]\w*\s*=\s*ssl\.(?:_create_unverified_context|create_default_context)\([^)]*\)$/.test(
        stmt,
      )
    ) {
      index++;
      continue;
    }
    break;
  }
  return { context, rest: statements.slice(index) };
}

function resolvePythonUrl(
  expr: string,
  context: PythonContext,
  loopVar?: string,
  loopValue?: string,
): string | undefined {
  const trimmed = expr.trim();
  const literal = /^(["'])(https?:\/\/[^"'\s\\]+)\1$/.exec(trimmed);
  if (literal) return literal[2];
  if (loopVar && loopValue && trimmed === loopVar && /^https?:\/\//i.test(loopValue))
    return loopValue;
  const fstring = /^f(["'])([^"'\r\n]+)\1$/i.exec(trimmed);
  if (fstring) {
    let unresolved = false;
    const expanded = fstring[2]!.replace(/\{([A-Za-z_]\w*)\}/g, (_m, name: string) => {
      if (loopVar && name === loopVar && loopValue !== undefined) return loopValue;
      const value = context.strings.get(name);
      if (value === undefined) unresolved = true;
      return value ?? "";
    });
    if (!unresolved && /^https?:\/\/[^\s{}]+$/i.test(expanded)) return expanded;
  }
  const concat = /^([^\s+]+)\s*\+\s*([^\s+]+)$/.exec(trimmed);
  if (concat) {
    const readPart = (part: string): string | undefined => {
      const quoted = /^(["'])([^"'\r\n]+)\1$/.exec(part);
      if (quoted) return quoted[2];
      if (loopVar && part === loopVar) return loopValue;
      return context.strings.get(part);
    };
    const left = readPart(concat[1]!);
    const right = readPart(concat[2]!);
    if (left && right && /^https?:\/\//i.test(left)) return left.replace(/\/$/, "") + right;
  }
}

function parsePythonCall(
  expr: string,
  context: PythonContext,
  loopVar?: string,
  loopValue?: string,
): RecordedRequest | undefined {
  const match =
    /^([A-Za-z_][\w.]*)\.(get|post|put|patch|delete|head|options|urlopen)\(\s*([^,()]+)(,[^()]*)?\)$/i.exec(
      expr.trim(),
    );
  if (!match) return;
  const receiver = match[1]!;
  const op = match[2]!.toLowerCase();
  const isUrllib = receiver === "urllib.request" && op === "urlopen";
  const isClient =
    (receiver === "requests" || receiver === "httpx" || context.sessions.has(receiver)) &&
    op !== "urlopen";
  if (!isUrllib && !isClient) return;
  const url = resolvePythonUrl(match[3]!, context, loopVar, loopValue);
  if (!url) return;
  const result = request(isUrllib ? "GET" : op, url);
  if (!result || !pythonOptions((match[4] ?? "").trim(), result)) return;
  return result;
}

function parsePythonPrintMode(
  printArgs: string,
  responseVar: string,
  loopVar?: string,
): { numericStatus: boolean; pathStatus: boolean } | undefined {
  const args = printArgs.trim();
  const statusProp = new RegExp(
    `^${responseVar}\\.(?:status_code|status|getcode\\(\\))$`,
  );
  if (statusProp.test(args)) return { numericStatus: true, pathStatus: false };
  const bodyProp = new RegExp(`^${responseVar}\\.(?:text|json\\(\\)|read\\(\\))$`);
  if (bodyProp.test(args)) return { numericStatus: false, pathStatus: false };
  if (loopVar) {
    // 支持 print(p, r.status_code)、print(r.status_code, p) 及对应 f-string 带路径状态行。
    const pairPrint = new RegExp(
      `^(?:${loopVar}\\s*,\\s*${responseVar}\\.(?:status_code|status|getcode\\(\\))|${responseVar}\\.(?:status_code|status|getcode\\(\\))\\s*,\\s*${loopVar})$`,
    );
    if (pairPrint.test(args)) return { numericStatus: false, pathStatus: true };
    const fstringPrint = new RegExp(
      `^f(["'])(?:\\{${loopVar}\\}(?:\\s*:\\s*|\\s*->\\s*|\\s+)\\[?\\{${responseVar}\\.(?:status_code|status|getcode\\(\\))\\}\\]?|\\[?\\{${responseVar}\\.(?:status_code|status|getcode\\(\\))\\}\\]?(?:\\s*:\\s*|\\s*->\\s*|\\s+)\\{${loopVar}\\})\\1$`,
      "i",
    );
    if (fstringPrint.test(args)) return { numericStatus: false, pathStatus: true };
  }
}

function parsePythonInline(script: string): TranscriptVisit[] | undefined {
  const all = splitPythonTopLevel(script);
  if (!all.length) return;
  const { context, rest } = consumePythonSetup(all);
  if (!rest.length) return;

  // 1. 单次直线调用：print(requests.get(...).status_code) 或 r = requests.get(...); print(r.status_code)
  if (rest.length === 1) {
    const direct = /^print\(\s*([\s\S]+?)\.(status_code|status|getcode\(\)|text|json\(\)|read\(\))\s*\)$/.exec(
      rest[0]!.trim(),
    );
    if (direct) {
      const req = parsePythonCall(direct[1]!, context);
      if (req) {
        return [
          {
            request: req,
            numericStatus: /^(?:status_code|status|getcode\(\))$/.test(direct[2]!),
          },
        ];
      }
    }
  }
  if (rest.length === 2) {
    const assign = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(rest[0]!.trim());
    const print = /^print\(\s*([\s\S]+)\s*\)$/.exec(rest[1]!.trim());
    if (assign && print) {
      const mode = parsePythonPrintMode(print[1]!, assign[1]!);
      const req = mode && parsePythonCall(assign[2]!, context);
      if (req && mode) return [{ request: req, ...mode }];
    }
  }

  // 2. Python for 循环批量探测：
  //    a) for p in paths:\n r = requests.get(...)\n print(p, r.status_code)
  //    b) for p in paths:\n print(p, requests.get(...).status_code)
  const loopHeader = /^for\s+([A-Za-z_]\w*)\s+in\s+(.+):$/.exec(rest[0]!.trim());
  if (!loopHeader || (rest.length !== 2 && rest.length !== 3)) return;
  if (!rest.slice(1).every((line) => /^[ \t]+/.test(line))) return;
  const loopVar = loopHeader[1]!;
  const iterable = loopHeader[2]!.trim();
  const items = /^\[([\s\S]+)\]$/.test(iterable)
    ? parsePythonStringList(iterable.slice(1, -1))
    : context.lists.get(iterable);
  if (!items?.length) return;
  let callExpr: string;
  let mode: { numericStatus: boolean; pathStatus: boolean } | undefined;
  if (rest.length === 3) {
    const assign = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(rest[1]!.trim());
    const print = /^print\(\s*([\s\S]+)\s*\)$/.exec(rest[2]!.trim());
    if (!assign || !print) return;
    mode = parsePythonPrintMode(print[1]!, assign[1]!, loopVar);
    callExpr = assign[2]!;
  } else {
    const print = /^print\(\s*([\s\S]+)\s*\)$/.exec(rest[1]!.trim());
    if (!print) return;
    const args = print[1]!.trim();
    const directStatus = /^([\s\S]+?)\.(?:status_code|status|getcode\(\))$/.exec(args);
    const pairLeft = new RegExp(
      `^${loopVar}\\s*,\\s*([\\s\\S]+?)\\.(?:status_code|status|getcode\\(\\))$`,
    ).exec(args);
    const pairRight = new RegExp(
      `^([\\s\\S]+?)\\.(?:status_code|status|getcode\\(\\))\\s*,\\s*${loopVar}$`,
    ).exec(args);
    if (pairLeft) {
      callExpr = pairLeft[1]!;
      mode = { numericStatus: false, pathStatus: true };
    } else if (pairRight) {
      callExpr = pairRight[1]!;
      mode = { numericStatus: false, pathStatus: true };
    } else if (directStatus) {
      callExpr = directStatus[1]!;
      mode = { numericStatus: true, pathStatus: false };
    } else return;
  }
  if (!mode || (!mode.numericStatus && !mode.pathStatus)) return;
  const visits: TranscriptVisit[] = [];
  for (const item of items) {
    const req = parsePythonCall(callExpr, context, loopVar, item);
    if (!req) return;
    visits.push({
      request: req,
      numericStatus: mode.numericStatus,
      pathStatus: mode.pathStatus,
      discardsBody: true,
    });
  }
  return visits;
}

export function inlineRequests(command: string): TranscriptVisit[] | undefined {
  // 只接受直线执行的字面调用或有限字面列表循环，且输出表达式必须读取该次调用的响应。
  const heredoc =
    /^(python3?|node)(?:[ \t]+-)?[ \t]*<<[ \t]*(['"]?)(\w+)\2[ \t]*\r?\n([\s\S]*?)\r?\n\3$/.exec(
      command,
    );
  const args = heredoc ? undefined : literalWords(command);
  const program = heredoc?.[1] ?? args?.[0];
  const script =
    heredoc?.[4] ??
    (args?.length === 3 && args[1] === (program === "node" ? "-e" : "-c") ? args[2] : undefined);
  if (!script || !program || !/^(?:python3?|node)$/.test(program)) return;
  if (program === "node") {
    const fetch =
      /^(?:(?:const|let)\s+(\w+)\s*=\s*await\s+)?fetch\(\s*(["'])(https?:\/\/[^"'\s]+)\2\s*(?:,\s*\{\s*method\s*:\s*["'](\w+)["']\s*\})?\s*\)([\s\S]*)$/i.exec(
        script.trim(),
      );
    if (!fetch) return;
    const suffix = fetch[5]!.trim().replace(/;$/, "");
    const output = fetch[1]
      ? /^;?\s*console\.log\(\s*(?:await\s+)?(\w+)\.(?:status|text\(\)|json\(\))\s*\)$/.exec(
          suffix,
        )?.[1] === fetch[1]
      : /^\.then\(\s*(\w+)\s*=>\s*console\.log\(\s*\1\.status\s*\)\s*\)$/.test(suffix) ||
        /^\.then\(\s*(\w+)\s*=>\s*\1\.(?:json|text)\(\)\s*\)\s*\.then\(\s*console\.log\s*\)$/.test(
          suffix,
        );
    const result = output && request(fetch[4] ?? "GET", fetch[3]!);
    return result ? [{ request: result, numericStatus: /\.status\s*\)/.test(suffix) }] : undefined;
  }
  return parsePythonInline(script);
}
