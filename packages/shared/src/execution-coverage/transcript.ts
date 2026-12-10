import type { CoverageToolCall } from "./types.js";
import { httpUrl } from "./assets.js";
import { cliRequest, inlineRequests, literalWords } from "./transcript-clients.js";
import {
  decodeOutput,
  isHeadResponse,
  record,
  responseOutcome,
  transcriptCurl,
  trimPreview,
  type RecordedRequest,
  type TranscriptVisit,
} from "./requests.js";

type Entry = { label: string } | TranscriptVisit;
const unsafeShell = /\|\||\$\(|\x60|2>(?!&1(?:\s|$)|\/dev\/null(?:\s|$))/;

function statements(command: string): string[] | undefined {
  const result: string[] = [];
  let start = 0;
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (char === "\\" && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (quote === char) quote = "";
    } else if (char === "'" || char === '"') quote = char;
    else if (char === ";" || char === "\n" || command.startsWith("&&", i)) {
      const part = command.slice(start, i).trim();
      if (part) result.push(part);
      if (char === "&") i++;
      start = i + 1;
    }
  }
  if (quote) return;
  const last = command.slice(start).trim();
  if (last) result.push(last);
  return result;
}

function displayLabel(line: string): string | undefined {
  const words = literalWords(line);
  if (!words) return;
  let value: string;
  if (words[0] === "echo" && !/^-[neE]+$/.test(words[1] ?? "")) value = words.slice(1).join(" ");
  else if (words[0] === "printf" && words.length === 3 && words[1] === "%s\\n") value = words[2]!;
  else if (words[0] === "printf" && words.length === 2)
    value = words[1]!.replace(/^(?:\\n)+|(?:\\n)+$/g, "");
  else return;
  // 标签只用于划分输出，不允许包含 HTTP 状态行、JSON 或响应码。
  if (
    /^[-=*#_:]{2,}$/.test(value) ||
    (/^[\p{L}\p{N}_ ./=:#-]+$/u.test(value) &&
      /\p{L}/u.test(value) &&
      !/\b(?:HTTP|\d{3})\b/i.test(value))
  )
    return value.trim();
}

function expandShellVariables(
  line: string,
  variables: ReadonlyMap<string, string>,
): string | undefined {
  if (/\\\$/.test(line)) return;
  let unresolved = false;
  const expanded = line.replace(
    /'[^'\r\n]*'|\$(?:\{(\w+)\}|([a-z_]\w*)|[?*!@#])/gi,
    (match: string, braces: string | undefined, name: string | undefined) => {
      if (match.startsWith("'")) return match;
      const value = variables.get(braces ?? name ?? "");
      if (value === undefined) unresolved = true;
      return value ?? match;
    },
  );
  return unresolved ? undefined : expanded;
}

function literalVisit(line: string, variables: ReadonlyMap<string, string>): Entry | undefined {
  const expanded = expandShellVariables(line, variables);
  if (expanded === undefined) return;
  const curl = transcriptCurl(expanded);
  if (curl) return curl;
  const request = cliRequest(expanded);
  return request && { request, numericStatus: false };
}

function extractEntries(command: string): Entry[] | undefined {
  if (unsafeShell.test(command)) return;
  const inline = inlineRequests(command);
  if (inline) return inline;
  const parts = statements(command);
  if (!parts) return;
  const entries: Entry[] = [];
  const variables = new Map<string, string>();
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const assignment = /^([A-Za-z_]\w*)=(["']?)(https?:\/\/[\w./:%-]+)\2$/.exec(part);
    if (assignment) {
      variables.set(assignment[1]!, assignment[3]!);
      continue;
    }
    const loop = /^for[ \t]+([A-Za-z_]\w*)[ \t]+in[ \t]+(.+)$/.exec(part);
    if (loop) {
      const paths = literalWords(loop[2]!);
      const next = parts[++i];
      if (!paths?.length || !next) return;
      const bodyParts: string[] = [];
      if (next === "do") {
        i++;
      } else {
        const inlineDo = next.match(/^do[ \t]+(.+)$/)?.[1];
        if (!inlineDo) return;
        bodyParts.push(inlineDo);
        i++;
      }
      while (i < parts.length && parts[i] !== "done") {
        bodyParts.push(parts[i]!);
        i++;
      }
      if (!bodyParts.length || parts[i] !== "done") return;
      for (const path of paths) {
        if (!/^\/(?!\/)[\w./?=&%:-]*$/.test(path)) return;
        variables.set(loop[1]!, path);
        for (const bodyPart of bodyParts) {
          const expanded = expandShellVariables(bodyPart, variables);
          if (expanded === undefined) return;
          const label = displayLabel(expanded);
          const entry = label !== undefined ? { label } : literalVisit(bodyPart, variables);
          if (!entry) return;
          entries.push(entry);
        }
      }
    } else {
      const label = displayLabel(part);
      const entry = label !== undefined ? { label } : literalVisit(part, variables);
      if (!entry) return;
      entries.push(entry);
    }
  }
  return entries;
}

type Outcome = Pick<RecordedRequest, "status">;
function response(text: string, visit: TranscriptVisit, combined: boolean): Outcome | undefined {
  const statusLine = /^HTTP\/\d+(?:\.\d+)?\s+[2-5]\d\d\b/i.test(text);
  if (statusLine && (!combined || (visit.headersOnly && isHeadResponse(text))))
    return responseOutcome({ stdout: text });
  if (visit.numericStatus && (!combined || visit.discardsBody) && /^[2-5]\d\d$/.test(text))
    return { status: Number(text) };
  if (visit.pathStatus && (!combined || visit.discardsBody)) {
    const pathFirst =
      /^(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(\S+?)(?:\s*:\s*|\s*->\s*|\s+)\[?([2-5]\d\d)\]?$/i.exec(
        text,
      );
    const statusFirst = /^\[?([2-5]\d\d)\]?(?:\s*:\s*|\s*->\s*|\s+)(\S+)$/.exec(text);
    const target = pathFirst?.[1] ?? statusFirst?.[2];
    const code = pathFirst?.[2] ?? statusFirst?.[1];
    if (target && code) {
      const expectedPath = visit.request.rawPath ?? visit.request.url.pathname;
      const matched = /^https?:\/\//i.test(target)
        ? httpUrl(target)?.href === visit.request.url.href
        : target === expectedPath || target === expectedPath + visit.request.url.search;
      if (matched) return { status: Number(code) };
    }
  }
  const clientLine = /^(https?:\/\/\S+)\s+\[([2-5]\d\d)\]$/.exec(text);
  if (clientLine && httpUrl(clientLine[1]!)?.href === visit.request.url.href)
    return { status: Number(clientLine[2]) };
  // 一个响应本身就可能含多行 JSON，行数不能证明有相同数量的请求获得响应。
  if (combined) return;
  const json = decodeOutput(text);
  if (typeof json === "object" && json !== null) return {};
  if (/^(?:<!doctype html\b|<html(?:\s|>))/i.test(text)) return {};
}

function recordedResponses(entries: Entry[], stdout: string): RecordedRequest[] {
  const lines = stdout.trim().split(/\r?\n/);
  const requests: RecordedRequest[] = [];
  let cursor = 0;
  let start = 0;
  // 标签划分相邻的请求组。没有标签时，批次需要逐项对应的完整响应。
  for (let i = 0; i <= entries.length; i++) {
    const entry = entries[i];
    if (entry && !("label" in entry)) continue;
    const end = entry ? lines.indexOf(entry.label, cursor) : lines.length;
    if (end < 0) return [];
    const visits = entries.slice(start, i) as TranscriptVisit[];
    const text = lines.slice(cursor, end).join("\n").trim();
    if (!visits.length) {
      if (text) return [];
    } else {
      const chunks =
        visits.length === 1
          ? [text]
          : /^HTTP\//i.test(text)
            ? text.split(/\n\s*\n(?=HTTP\/\d)/i)
            : text.split(/\n/).filter((line) => line.trim());
      if (chunks.length !== visits.length) return [];
      for (const [index, visit] of visits.entries()) {
        const chunk = chunks[index]!.trim();
        const outcome = response(chunk, visit, visits.length > 1);
        if (!outcome) return [];
        const preview = trimPreview(chunk);
        requests.push({
          ...visit.request,
          ...outcome,
          ...(preview ? { responsePreview: preview } : {}),
          completed: true,
        });
      }
    }
    cursor = end + 1;
    start = i + 1;
  }
  return requests;
}

export function transcriptRequests(
  call: CoverageToolCall,
  output: unknown,
  native: RecordedRequest[],
): RecordedRequest[] {
  if (call.toolName !== "Bash") return native;
  const input = record(call.input);
  const result = record(output);
  if (typeof input?.command !== "string") return native;
  if (native.some((item) => !item.completed)) return native;
  if (native.length === 1 && native[0]!.status !== undefined) return native;
  const entries = extractEntries(input.command.trim());
  if (!entries) return native;
  const discovered = native.length
    ? native
    : entries.flatMap((entry) => ("request" in entry ? [entry.request] : []));
  if (
    input.run_in_background === true ||
    call.status !== "completed" ||
    !result ||
    result.exitCode !== 0 ||
    (result.status !== undefined &&
      result.status !== "completed" &&
      typeof result.status !== "number") ||
    result.isError ||
    result.interrupted ||
    result.cancelled ||
    result.timedOut ||
    result.backgroundTaskId ||
    result.stdoutTruncated ||
    result.stderrTruncated ||
    typeof result.stdout !== "string"
  )
    return discovered;
  const receipts = recordedResponses(entries, result.stdout);
  return receipts.length ? receipts : discovered;
}

const transferErrors: Record<string, string> = {
  ETIMEDOUT: "timeout",
  ECONNREFUSED: "connection refused",
  ECONNRESET: "connection reset",
  ENOTFOUND: "DNS lookup failed",
  EAI_AGAIN: "DNS lookup failed",
};

export function transportFailure(call: CoverageToolCall, output: unknown): string | undefined {
  const data = record(output);
  if (
    (call.status !== "completed" && call.status !== "error") ||
    data?.backgroundTaskId ||
    record(call.input)?.run_in_background ||
    data?.cancelled ||
    data?.interrupted
  )
    return;
  if (data?.timedOut === true) return "timeout";
  if (
    call.toolName === "Bash" &&
    typeof data?.exitCode === "number" &&
    /^\s*curl(?:\.exe)?\s/i.test(String(record(call.input)?.command)) &&
    !String(record(call.input)?.command).includes("|")
  ) {
    if (data.exitCode === 28) return "timeout";
    if (data.exitCode === 6) return "DNS lookup failed";
    if (data.exitCode === 7) return "connection failed";
  }
  if (call.status !== "error" && !data?.isError) return;
  const error = record(data?.error) ?? data;
  const code = error?.code ?? error?.name;
  if (typeof code === "string" && Object.hasOwn(transferErrors, code)) return transferErrors[code];
  const message = error?.message ?? data?.error ?? output;
  if (typeof message === "string") {
    const name = /\b(ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN)\b/.exec(message)?.[1];
    if (name) return transferErrors[name];
    if (/\b(?:timed out|TimeoutError)\b/i.test(message)) return "timeout";
  }
}
