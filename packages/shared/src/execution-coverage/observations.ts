import {
  annotationParameters,
  discoveryText,
  httpUrl,
  isConfigName,
  observeText,
  parameterNames,
  scriptConfigEntries,
  type AddReference,
} from "./assets.js";
import { decodeOutput, record } from "./requests.js";
import type { ArtifactSourceKind } from "./types.js";

export interface ArtifactMetadata {
  parameters: Set<string>;
  intelClues: Set<string>;
}

function observeDocumentText(
  text: string,
  base: URL | undefined,
  add: AddReference,
  metadata?: ArtifactMetadata,
) {
  if (!base) return;
  for (const match of text.matchAll(/\$([a-z_]\w*)\s*:\s*[A-Za-z_[!]/gi))
    metadata?.parameters.add(match[1]!);
  // YAML 文档只读取 paths 下的路径、方法与参数名，示例正文可能含有私密数据。
  if (!/^(?:openapi|swagger):/m.test(text)) return;
  const paths = /^paths:[ \t]*(?:#.*)?\r?\n((?:[ \t]+[^\n]*(?:\n|$)|\r?\n)*)/m.exec(text)?.[1];
  if (!paths) return;
  let path: URL | undefined;
  let method: string | undefined;
  let routeIndent: number | undefined;
  let methodIndent: number | undefined;
  let paramIndent: number | undefined;
  let listIndent: number | undefined;
  for (const line of paths.split(/\r?\n/)) {
    const field = /^(\s+)(.+)$/.exec(line);
    if (!field) continue;
    const indent = field[1]!.length;
    const value = field[2]!;
    const route = /^["']?(\/[^"'#\s]*)["']?:\s*$/.exec(value);
    if (route && (routeIndent === undefined || indent === routeIndent)) {
      routeIndent = indent;
      path = httpUrl(route[1]!, base);
      method = undefined;
      methodIndent = undefined;
      paramIndent = undefined;
      continue;
    }
    if (!path) continue;
    if (paramIndent !== undefined && indent <= paramIndent && !value.startsWith("-"))
      paramIndent = undefined;
    const verb = /^(get|post|put|patch|delete|head|options):\s*$/i.exec(value)?.[1];
    if (verb && (methodIndent === undefined || indent === methodIndent)) {
      methodIndent = indent;
      method = verb.toUpperCase();
      add(method, path, [], { origin: "openapi", sourceKind: "api-doc" });
    } else if (value === "parameters:") {
      paramIndent = indent;
      listIndent = undefined;
    } else if (method && paramIndent !== undefined) {
      if (value.startsWith("-")) listIndent ??= indent;
      if (listIndent === undefined || (indent !== listIndent && indent !== listIndent + 2))
        continue;
      const name = /^(?:-\s*)?name:\s*["']?([\w.-]+)["']?\s*$/.exec(value)?.[1];
      if (name) add(method, path, [name], { origin: "openapi", sourceKind: "api-doc" });
    }
  }
}

export function observeResourceXml(
  text: string,
  base: URL,
  add: AddReference,
  metadata: ArtifactMetadata,
  includeLocalDetails = false,
): void {
  for (const element of text.matchAll(
    /<(meta-data|string|data)\b([^<>]*)(?:>([^<]*)<\/\1>|\/?>)/gi,
  )) {
    const attributes = new Map<string, string>();
    for (const field of element[2]!.matchAll(/\s((?:android:)?[\w-]+)\s*=\s*(["'])([^"'<>]*)\2/g))
      attributes.set(field[1]!, field[3]!);
    const name = attributes.get("android:name") ?? attributes.get("name");
    if (name && isConfigName(name)) {
      const val = (attributes.get("android:value") ?? element[3])?.replace(/\s+/g, " ").trim();
      metadata.intelClues.add(
        includeLocalDetails && val ? `${name} = ${val.slice(0, 160)}` : name,
      );
    }
    if (element[1]?.toLowerCase() !== "data") continue;
    const path = attributes.get("android:path") ?? attributes.get("android:pathPrefix");
    if (path?.startsWith("/") && !path.startsWith("//")) {
      const url = httpUrl(path, base);
      if (url) add("GET", url);
    }
  }
}

function documentFields(
  data: Record<string, unknown>,
  base: URL,
  add: AddReference,
  metadata?: ArtifactMetadata,
) {
  const schema = record(record(data.data)?.__schema ?? data.__schema);
  if (metadata && Array.isArray(schema?.types))
    for (const type of schema.types) {
      const fields = record(type)?.fields;
      if (!Array.isArray(fields)) continue;
      for (const field of fields) {
        const args = record(field)?.args;
        if (Array.isArray(args))
          for (const arg of args) {
            const name = record(arg)?.name;
            if (typeof name === "string" && /^[a-z_]\w*$/i.test(name))
              metadata.parameters.add(name);
          }
      }
    }
  for (const context of Object.values(record(data.contexts) ?? {})) {
    const mappings = record(record(context)?.mappings);
    for (const handlers of [mappings?.dispatcherServlets, mappings?.dispatcherHandlers]) {
      for (const group of Object.values(record(handlers) ?? {})) {
        if (!Array.isArray(group)) continue;
        for (const entry of group) {
          const conditions = record(record(record(entry)?.details)?.requestMappingConditions);
          if (!Array.isArray(conditions?.patterns) || !Array.isArray(conditions.methods)) continue;
          const names = Array.isArray(conditions.params)
            ? conditions.params.flatMap((param) => {
                const name = record(param)?.name;
                return typeof name === "string" && /^[\w.-]+$/.test(name) ? [name] : [];
              })
            : [];
          for (const method of conditions.methods) {
            if (
              typeof method !== "string" ||
              !/^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)
            )
              continue;
            for (const pattern of conditions.patterns) {
              if (typeof pattern !== "string" || !/^\/(?!\/)/.test(pattern)) continue;
              const url = httpUrl(pattern, base);
              if (url) add(method, url, names, { sourceKind: "api-doc", origin: "openapi" });
            }
          }
        }
      }
    }
  }
}

interface ObservationContext {
  fallback?: URL;
  targetRoots?: ReadonlySet<string>;
  passiveMode?: false | "script" | "config" | "html";
  kind?: ArtifactSourceKind;
  metadata?: ArtifactMetadata;
  fileContent?: boolean;
  includeLocalDetails?: boolean;
}

export function observeOutput(
  output: unknown,
  source: URL | undefined,
  add: AddReference,
  {
    fallback,
    targetRoots,
    passiveMode = false,
    kind,
    metadata,
    fileContent,
    includeLocalDetails = false,
  }: ObservationContext = {},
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
      if (typeof decoded !== "string") {
        pending.push(decoded);
        continue;
      }
      if (metadata) {
        const code = discoveryText(decoded);
        for (const key of scriptConfigEntries(decoded, includeLocalDetails))
          metadata.intelClues.add(key);
        for (const name of parameterNames(code)) metadata.parameters.add(name);
        if (kind === "decompiled")
          for (const name of annotationParameters(code)) metadata.parameters.add(name);
      }
      if (kind === "api-doc") {
        observeDocumentText(decoded, source ?? fallback, add, metadata);
      } else
        observeText(
          decoded,
          source,
          add,
          fallback,
          targetRoots,
          passiveMode,
          kind,
          includeLocalDetails,
        );
      continue;
    }
    if (value === null || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    const data = record(value);
    if ((passiveMode === "script" || passiveMode === "config") && source && data) {
      const keys = scriptConfigEntries(data, includeLocalDetails);
      if (keys.size) add("GET", source, [], { intelClues: keys });
    }
    if (metadata && data)
      for (const key of scriptConfigEntries(data, includeLocalDetails))
        metadata.intelClues.add(key);
    if (kind && Array.isArray(data?.sourcesContent)) {
      for (const content of data.sourcesContent)
        if (typeof content === "string") pending.push(content);
    }
    const paths = data && record(data.paths);
    const documentBase = source ?? fallback;
    if (kind === "api-doc" && data && documentBase)
      documentFields(data, documentBase, add, metadata);
    if (paths && documentBase && (data.openapi || data.swagger)) {
      const documentNames = new Set<string>();
      const servers = Array.isArray(data.servers)
        ? data.servers.flatMap((server) => {
            const value = record(server)?.url;
            if (typeof value !== "string" || value.includes("{")) return [];
            const url = httpUrl(value, documentBase);
            return url ? [url] : [];
          })
        : [
            httpUrl(
              typeof data.basePath === "string" && /^\/(?!\/)/.test(data.basePath)
                ? data.basePath
                : "/",
              documentBase,
            ) ?? documentBase,
          ];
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
          for (const name of params) documentNames.add(name);
          for (const server of servers) {
            const url = httpUrl(server.pathname.replace(/\/$/, "") + path, server);
            if (url)
              add(method.toUpperCase(), url, params, { origin: "openapi", sourceKind: "api-doc" });
          }
        }
      }
      if (source) add("GET", source, documentNames, { artifact: "api-doc" });
      continue;
    }
    if (fileContent || ((kind || passiveMode === "config") && value !== output)) continue;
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
