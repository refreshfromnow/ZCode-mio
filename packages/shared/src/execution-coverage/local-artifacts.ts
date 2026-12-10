import { artifactKind, displayCoveragePath, httpUrl } from "./assets.js";
import { decodeOutput, record } from "./requests.js";
import type { ArtifactSourceKind, CoverageToolCall } from "./types.js";

interface CollectedPath {
  path: string;
  remote?: URL;
  directory?: boolean;
}

export interface ArtifactRecord {
  path: string;
  kind: ArtifactSourceKind;
  remote?: URL;
  contents: unknown[];
}

const REVERSE_TOOL =
  /^(?:jadx(?:-cli)?|apktool|d(?:ex)?2j(?:ar)?(?:-dex2jar)?|baksmali|cfr|fernflower|ghidra(?:Run)?|analyzeHeadless|radare2|r2|objdump|strings|asar|(?:wxappUnpacker|wuWxapkg|wxapkg|unveilr|unpack)(?:[\w.-]*)|(?:source-?map)(?:[-\w.]*))$/i;
const ARCHIVE = /\.(?:apk|jar|ipa|asar|wxapkg)$/i;
const SOURCE_FILE = /\.(?:java|kt|smali|cs|py|[ch]|cpp|hpp|json|xml)$/i;

function localPath(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const path = value.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (
    !path ||
    path.replace(/^[a-z]:\//i, "").includes(":") ||
    /^[-\s]/.test(path) ||
    /[?#<>"'$\x60|=\p{Cc}]/u.test(path)
  )
    return;
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);
  }
  const prefix = path.startsWith("//") ? "//" : path.startsWith("/") ? "/" : "";
  const result = prefix + parts.join("/");
  return result && result !== "/" ? displayCoveragePath(result) : undefined;
}

function outputArgument(words: string[], flags: readonly string[]): string | undefined {
  for (const [i, word] of words.entries()) {
    for (const flag of flags) {
      if (word === flag) return words[i + 1];
      if (word.startsWith(flag + "=")) return word.slice(flag.length + 1);
      if (/^-[oOd]$/.test(flag) && word.startsWith(flag) && word.length > 2) return word.slice(2);
    }
  }
  return undefined;
}

function programName(word: string | undefined): string {
  return (
    word
      ?.split(/[\\/]/)
      .at(-1)
      ?.replace(/\.(?:exe|bat|cmd|js|py|jar)$/i, "") ?? ""
  );
}

function collectCommand(words: string[], paths: CollectedPath[]): boolean {
  const program = programName(words[0]);
  const args = words.slice(1);
  if (/^(?:curl|wget)$/i.test(program)) {
    const urls = args.filter((arg) => /^https?:\/\//i.test(arg));
    const url = urls.length === 1 ? httpUrl(urls[0]!) : undefined;
    if (!url || !artifactKind(url.pathname)) return false;
    const curl = program.toLowerCase() === "curl";
    const flag = curl ? "-o" : "-O";
    const cluster = curl ? /^-[fksSL]*o(.*)$/ : /^-[nqv]*O(.*)$/;
    const index = args.findIndex((word) => cluster.test(word));
    const destination =
      outputArgument(args, [flag, curl ? "--output" : "--output-document", ">"]) ??
      (index >= 0 ? cluster.exec(args[index]!)?.[1] || args[index + 1] : undefined);
    if (destination === "-" || /^(?:\/dev\/null|nul)$/i.test(destination ?? "")) return false;
    const path = localPath(
      destination ??
        (!curl || args.includes("-O") || args.includes("--remote-name")
          ? url.pathname.split("/").at(-1)
          : undefined),
    );
    if (!path) return false;
    const directory = outputArgument(args, curl ? ["--output-dir"] : ["-P", "--directory-prefix"]);
    paths.push({ path: resolveListedPath(path, directory) ?? path, remote: url });
    return true;
  }
  const tool = /^(?:node|npx|python3?|java)$/i.test(program)
    ? programName(args.find((word) => !word.startsWith("-"))).replace(/[-.]\d[\w.-]*$/, "")
    : program;
  const archive = args.find((word) => ARCHIVE.test(word));
  const unpack = /^(?:unzip|7z|7za|tar|Expand-Archive)$/i.test(program) && Boolean(archive);
  if (!unpack && !REVERSE_TOOL.test(tool)) return false;
  if (args.some((word) => ["--help", "--version"].includes(word)) || !args.length) return false;
  if ((tool === "asar" && args.includes("pack")) || (tool === "apktool" && args.includes("b")))
    return false;
  const file = localPath(outputArgument(args, [">"]));
  if (file) paths.push({ path: file });
  const dir =
    localPath(
      outputArgument(args, [
        "-d",
        "-o",
        "-C",
        "--output-dir",
        "--outputdir",
        "--output",
        "--out-dir",
        "--dest",
        "-DestinationPath",
      ]),
    ) ??
    (tool === "asar" && args.includes("extract") ? localPath(args.at(-1)) : undefined) ??
    (!file && archive ? localPath(archive.replace(ARCHIVE, "")) : undefined);
  if (dir) paths.push({ path: dir, directory: true });
  if (!file && !dir) {
    const input = args.findLast((word) => !word.startsWith("-") && /\.[\w-]+$/.test(word));
    const path = localPath(input);
    if (path) paths.push({ path });
  }
  return true;
}

function completedCollection(call: CoverageToolCall, paths: CollectedPath[]): boolean {
  const input = record(call.input);
  const result = record(decodeOutput(call.output));
  if (
    call.status !== "completed" ||
    typeof input?.command !== "string" ||
    input.run_in_background ||
    result?.isError ||
    result?.cancelled ||
    result?.interrupted ||
    result?.timedOut ||
    result?.backgroundTaskId ||
    (result?.exitCode !== undefined && result.exitCode !== 0) ||
    (typeof result?.status === "string" && result.status !== "completed")
  )
    return false;
  const tokens = input.command.match(/"[^"\r\n]*"|'[^'\r\n]*'|&&|\|\||[;\n|>]|[^\s"';&|>]+/g) ?? [];
  let words: string[] = [];
  let collected = false;
  for (const token of [...tokens, ";"]) {
    if (/^(?:;|&&|\|\||\||\n)$/.test(token)) {
      if (collectCommand(words, paths)) collected = true;
      words = [];
    } else words.push(token.replace(/^(["'])(.*)\1$/, "$2"));
  }
  return collected;
}

function pathMatches(path: string, capture: CollectedPath): boolean {
  const windows = /^[a-z]:\//i.test(path) || path.startsWith("//");
  const file = windows ? path.toLowerCase() : path;
  const root = windows ? capture.path.toLowerCase() : capture.path;
  if (file === root || (capture.directory && file.startsWith(root + "/"))) return true;
  if (/^(?:\/|[a-z]:\/)/i.test(root)) return false;
  return file.endsWith("/" + root) || Boolean(capture.directory && file.includes("/" + root + "/"));
}

function resolveListedPath(value: unknown, base: unknown): string | undefined {
  const path = localPath(value);
  const dir = localPath(base);
  if (!path || !dir || /^(?:\/|[a-z]:\/)/i.test(path) || path === dir || path.startsWith(dir + "/"))
    return path;
  return dir + "/" + path;
}

function readContents(output: unknown): unknown {
  const data = record(output);
  const nested = record(data?.file);
  return nested?.content ?? data?.content ?? data?.text ?? output;
}

export function recordedLocalArtifacts(
  calls: readonly CoverageToolCall[],
  explicitReview: boolean,
) {
  const captures: CollectedPath[] = [];
  const files = new Map<string, ArtifactRecord>();
  const observedCaptures = new Set<CollectedPath>();
  let collected = false;
  const addFile = (path: string | undefined, content?: unknown): void => {
    if (!path) return;
    const capture =
      captures.findLast((item) => !item.directory && pathMatches(path, item)) ??
      captures.findLast((item) => item.directory && pathMatches(path, item));
    if (!explicitReview && !capture && captures.length) return;
    const document = record(content);
    const docKind =
      (document && (document.openapi || document.swagger) && record(document.paths)) ||
      (typeof content === "string" && /^(?:openapi|swagger):/m.test(content));
    const kind = docKind
      ? "api-doc"
      : ((capture?.remote && artifactKind(capture.remote.pathname)) ??
        artifactKind(path) ??
        (SOURCE_FILE.test(path) || capture ? "decompiled" : undefined));
    if (!kind) return;
    if (capture) observedCaptures.add(capture);
    const key = JSON.stringify([path, capture?.remote?.hostname]);
    const file = files.get(key) ?? { path, kind, remote: capture?.remote, contents: [] };
    if (docKind) file.kind = "api-doc";
    if (content !== undefined) file.contents.push(content);
    files.set(key, file);
  };
  for (const call of calls) {
    if (call.toolName === "Bash") {
      if (completedCollection(call, captures)) collected = true;
      continue;
    }
    if (call.status !== "completed" || !["Read", "Grep", "Glob"].includes(call.toolName)) continue;
    const input = record(call.input);
    const output = decodeOutput(call.output);
    const data = record(output);
    const path = localPath(input?.file_path ?? input?.filePath ?? input?.path);
    const decompiledFile =
      path &&
      (/\.smali$/i.test(path) ||
        /(?:^|\/)(?:jadx|apktool|ghidra|decompiled)(?:[-_][\w.-]+)?\//i.test(path));
    if (!(collected || explicitReview || decompiledFile)) continue;
    if (call.toolName === "Read") {
      // 原生 Read 可以直接返回文件正文；JSON 文件自己的 content 字段也是文件数据。
      const content =
        typeof call.output === "string" && !record(data?.file) ? call.output : readContents(output);
      if (typeof content === "string") {
        const plain = content.replace(/^[ \t]*\d+[ \t]*(?:→|\t) ?/gm, "");
        addFile(path, decodeOutput(plain));
      } else addFile(path, content);
      continue;
    }
    const names = data?.filenames ?? (Array.isArray(output) ? output : undefined);
    const single =
      call.toolName === "Grep" && path && (artifactKind(path) || SOURCE_FILE.test(path));
    if (Array.isArray(names))
      for (const name of names) addFile(single ? path : resolveListedPath(name, input?.path));
    const body = typeof output === "string" ? output : data?.content;
    if (typeof body !== "string") continue;
    const fragments = new Map<string, string[]>();
    const append = (file: string | undefined, text: string) => {
      if (!file) return;
      const lines = fragments.get(file) ?? [];
      lines.push(text);
      fragments.set(file, lines);
    };
    for (const line of body.split(/\r?\n/)) {
      if (call.toolName === "Glob" || data?.mode === "files_with_matches") {
        addFile(resolveListedPath(line, input?.path));
        continue;
      }
      const match = /^((?:[a-z]:[\\/])?[^:\r\n]+?\.[\w.-]+)(?::(?:\d+:)?|-\d+-)(.*)$/i.exec(line);
      if (match) append(single ? path : resolveListedPath(match[1], input?.path), match[2]!);
      else if (single) append(path, line.replace(/^\s*\d+[:-]/, ""));
      else if (/\.[\w.-]+$/.test(line)) addFile(resolveListedPath(line, input?.path));
    }
    for (const [file, lines] of fragments) addFile(file, lines.join("\n"));
  }
  for (const capture of captures) {
    if (!observedCaptures.has(capture)) addFile(capture.path);
  }
  return { files: [...files.values()], collected };
}
