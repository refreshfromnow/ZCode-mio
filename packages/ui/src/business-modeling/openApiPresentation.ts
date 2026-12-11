import { SOURCE_HTTP_METHODS } from "@zcode/shared/business-modeling";

const methods = new Set<string>(SOURCE_HTTP_METHODS.filter((method) => method !== "ANY"));
const MAX_REF_DEPTH = 24;
const MAX_EXPANDED_NODES = 4_000;

export interface OpenApiOperation {
  method: string;
  path: string;
  tags: string[];
  summary?: string;
  description?: string;
  fromSource: boolean;
  operation: Record<string, unknown>;
  pathParameters: unknown[];
}

export function openApiObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonBlankText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function getOpenApiOverview(document: Record<string, unknown>) {
  const info = openApiObject(document.info);
  const servers = Array.isArray(document.servers) ? document.servers : [];
  return {
    title: nonBlankText(info?.title)?.trim(),
    version: nonBlankText(info?.version)?.trim(),
    description: nonBlankText(info?.description),
    servers: servers.flatMap((item: unknown) => {
      const server = openApiObject(item);
      const url = nonBlankText(server?.url)?.trim();
      if (!url) return [];
      // OpenAPI 允许相对地址与模板变量。只在检查 URL 格式时为变量代入示例值。
      const candidate = url.replace(/:\{[^{}]+\}/gu, ":443").replace(/\{[^{}]+\}/gu, "example");
      if (/[{}\s\p{Cc}]/u.test(candidate) || !URL.canParse(candidate, "https://example.invalid/"))
        return [];
      return [{ url, description: nonBlankText(server?.description) }];
    }),
  };
}

function localPointer(document: Record<string, unknown>, reference: string): unknown {
  if (reference === "#") return document;
  if (!reference.startsWith("#/")) return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(reference.slice(2));
  } catch {
    return undefined;
  }
  let value: unknown = document;
  for (const token of pointer.split("/")) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function referencedObject(
  document: Record<string, unknown>,
  value: unknown,
  visited = new Set<string>(),
): Record<string, unknown> | null {
  const object = openApiObject(value);
  if (!object) return null;
  const { $ref, ...properties } = object;
  if (typeof $ref !== "string" || visited.has($ref) || visited.size >= MAX_REF_DEPTH) return object;
  const target = localPointer(document, $ref);
  if (!openApiObject(target)) return object;
  visited.add($ref);
  return { ...referencedObject(document, target, visited), ...properties };
}

export function getOpenApiOperations(document: Record<string, unknown>): OpenApiOperation[] {
  return Object.entries(openApiObject(document.paths) ?? {}).flatMap(([path, item]) => {
    if (!path.startsWith("/")) return [];
    const pathItem = referencedObject(document, item);
    const pathParameters = Array.isArray(pathItem?.parameters) ? pathItem.parameters : [];
    return Object.entries(pathItem ?? {}).flatMap(([key, value]) => {
      const method = key.toUpperCase();
      const operation = methods.has(method) ? referencedObject(document, value) : null;
      if (!operation) return [];
      const summary = typeof operation.summary === "string" ? operation.summary : undefined;
      const description =
        typeof operation.description === "string" ? operation.description : undefined;
      const tags = Array.isArray(operation.tags)
        ? operation.tags.filter((tag): tag is string => typeof tag === "string")
        : [];
      return [
        {
          method,
          path,
          tags,
          summary,
          description,
          fromSource: description?.trimStart().startsWith("来自源码") ?? false,
          operation,
          pathParameters,
        },
      ];
    });
  });
}

export function filterOpenApiOperations(
  operations: readonly OpenApiOperation[],
  { search, path, tag }: { search?: string; path?: string; tag?: string },
): OpenApiOperation[] {
  const needle = search?.trim().toLowerCase();
  return operations.filter((item) => {
    if ((path && item.path !== path) || (tag && !item.tags.includes(tag))) return false;
    return (
      !needle ||
      [
        item.method,
        item.path,
        item.summary,
        item.description,
        item.operation.operationId,
        ...item.tags,
      ].some((value) => typeof value === "string" && value.toLowerCase().includes(needle))
    );
  });
}

export function expandOpenApiRefs(
  document: Record<string, unknown>,
  value: unknown,
  maxDepth = MAX_REF_DEPTH,
): unknown {
  let remaining = MAX_EXPANDED_NODES;
  const visit = (entry: unknown, depth: number, refs: ReadonlySet<string>): unknown => {
    const object = openApiObject(entry);
    const reference = typeof object?.$ref === "string" ? object.$ref : undefined;
    if (depth >= maxDepth || remaining <= 0) return reference ? { $ref: reference } : null;
    remaining--;
    if (Array.isArray(entry)) {
      return entry.slice(0, remaining).map((child) => visit(child, depth + 1, refs));
    }
    if (!object) return entry;
    const properties = Object.fromEntries(
      Object.entries(object)
        .slice(0, remaining)
        .map(([name, child]) => [name, visit(child, depth + 1, refs)]),
    );
    const target =
      reference && !refs.has(reference) ? localPointer(document, reference) : undefined;
    if (target === undefined || !reference) return properties;
    const resolved = visit(target, depth + 1, new Set([...refs, reference]));
    const resolvedObject = openApiObject(resolved);
    delete properties.$ref;
    return resolvedObject ? { ...resolvedObject, ...properties } : resolved;
  };
  return visit(value, 0, new Set());
}
