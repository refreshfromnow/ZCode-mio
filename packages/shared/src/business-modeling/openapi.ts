import { isObject, serializedBytes, trimmed, upsert } from "./model-values.js";
import { pageOf } from "./model-view.js";
import type { BusinessModelEntity, BusinessModelRecord, ModelPageQuery } from "./types.js";

const MAX_DOCUMENT_BYTES = 512 * 1024;
const MAX_PATHS = 5_000;
const MAX_ENTITIES = 200;
const MAX_FIELDS = 200;
const MAX_RELATIONS = 50;
const MAX_TITLE_LENGTH = 80;
const MAX_REF_DEPTH = 4;
const MAX_REF_RESOLUTIONS_PER_PAGE = 80;
const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);

export function validateOpenApiDocument(value: unknown): string[] {
  if (!isObject(value)) return ["OpenAPI 必须是 JSON 对象。"];
  const errors: string[] = [];
  if (!/^3\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(trimmed(value.openapi))) {
    errors.push("openapi 必须是 OpenAPI 3.x 版本号，例如 3.1.0。");
  }
  if (!isObject(value.info) || !trimmed(value.info.title) || !trimmed(value.info.version)) {
    errors.push("info 必须包含非空的 title 和 version。");
  }
  if (!isObject(value.paths)) {
    errors.push("paths 必须是对象。");
  } else {
    const paths = Object.entries(value.paths);
    if (paths.length > MAX_PATHS) errors.push(`paths 超过 ${MAX_PATHS} 条路径。`);
    if (paths.some(([path]) => !path.startsWith("/"))) errors.push("paths 的键必须以 / 开头。");
    if (paths.some(([, item]) => !isObject(item))) errors.push("每条路径的值必须是对象。");
  }
  if (value.components !== undefined && !isObject(value.components)) {
    errors.push("components 必须是对象。");
  }
  try {
    if (serializedBytes(value) > MAX_DOCUMENT_BYTES) errors.push("OpenAPI 文档超过 512 KB。");
  } catch {
    errors.push("OpenAPI 文档必须可序列化为 JSON。");
  }
  return errors;
}

export function mergeOpenApiDraft(base: Record<string, unknown>, patch: Record<string, unknown>) {
  const next = { ...base, ...patch };
  if (isObject(patch.info)) {
    next.info = { ...(isObject(base.info) ? base.info : {}), ...patch.info };
  }
  if (isObject(patch.paths)) {
    next.paths = { ...(isObject(base.paths) ? base.paths : {}), ...patch.paths };
  }
  if (isObject(patch.components)) {
    const existing = isObject(base.components) ? base.components : {};
    const entries = Object.entries(patch.components).map(([section, values]) => {
      const before = Object.hasOwn(existing, section) ? existing[section] : undefined;
      return [section, isObject(values) && isObject(before) ? { ...before, ...values } : values];
    });
    next.components = { ...existing, ...Object.fromEntries(entries) };
  }
  return next;
}

export function normalizeModelTitle(value: string): string {
  return value
    .replace(/^\s*【[^】]*】\s*/, "")
    .replace(/[\s。；;，,、.]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE_LENGTH);
}

function normalizedList<T>(
  value: unknown,
  name: string,
  limit: number,
  errors: string[],
  normalize: (entry: unknown, where: string) => T | undefined,
): T[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > limit) {
    errors.push(`${name} 必须是最多包含 ${limit} 项的数组。`);
    return undefined;
  }
  return value.flatMap((entry, index) => {
    const result = normalize(entry, `${name}[${index}]`);
    return result === undefined ? [] : [result];
  });
}

export function normalizeEntities(input: unknown): {
  entities: BusinessModelEntity[];
  errors: string[];
} {
  const errors: string[] = [];
  function requiredObject(value: unknown, key: string, where: string) {
    if (isObject(value) && trimmed(value[key])) return value;
    errors.push(`${where} 必须是包含非空 ${key} 的对象。`);
    return undefined;
  }
  const entities = normalizedList(input, "entities", MAX_ENTITIES, errors, (value, where) => {
    const entity = requiredObject(value, "name", where);
    if (!entity) return undefined;
    const fields = normalizedList(
      entity.fields,
      `${where}.fields`,
      MAX_FIELDS,
      errors,
      (raw, at) => {
        const field = requiredObject(raw, "name", at);
        return (
          field && {
            name: trimmed(field.name),
            type: trimmed(field.type) || undefined,
            description: trimmed(field.description) || undefined,
          }
        );
      },
    );
    const relations = normalizedList(
      entity.relations,
      `${where}.relations`,
      MAX_RELATIONS,
      errors,
      (raw, at) => {
        const relation = requiredObject(raw, "target", at);
        return (
          relation && {
            target: trimmed(relation.target),
            kind: trimmed(relation.kind) || undefined,
            description: trimmed(relation.description) || undefined,
          }
        );
      },
    );
    return {
      name: trimmed(entity.name),
      description: trimmed(entity.description) || undefined,
      fields,
      relations,
    };
  });
  return { entities: entities ?? [], errors: errors.slice(0, 50) };
}

export function mergeBusinessEntities(
  base: readonly BusinessModelEntity[],
  incoming: readonly BusinessModelEntity[],
): BusinessModelEntity[] {
  return upsert(base, incoming, (entity) => entity.name);
}

export function businessEntityOverflow(
  entities: readonly BusinessModelEntity[],
): string | undefined {
  if (entities.length > MAX_ENTITIES) return `业务实体超过 ${MAX_ENTITIES} 项。`;
  if (serializedBytes(entities) > MAX_DOCUMENT_BYTES) return "业务实体超过 512 KB。";
  return undefined;
}

export function countOperations(paths: unknown): number {
  if (!isObject(paths)) return 0;
  return Object.values(paths).reduce<number>((total, item) => {
    if (!isObject(item)) return total;
    return (
      total +
      Object.entries(item).filter(
        ([method, value]) => HTTP_METHODS.has(method.toLowerCase()) && isObject(value),
      ).length
    );
  }, 0);
}

export function endpointsOf(doc: Record<string, unknown>) {
  if (!isObject(doc.paths)) return [];
  return Object.keys(doc.paths)
    .sort()
    .flatMap((path) => {
      const item = doc.paths as Record<string, unknown>;
      const pathItem = dereference(item[path], doc, new Set(), { remaining: MAX_REF_DEPTH });
      if (!isObject(pathItem)) return [];
      return Object.entries(pathItem).flatMap(([key, value]) => {
        const method = key.toLowerCase();
        return HTTP_METHODS.has(method) && isObject(value)
          ? [{ method, path, summary: trimmed(value.summary) || trimmed(value.operationId) }]
          : [];
      });
    });
}

export function apiModelOverview(record: BusinessModelRecord) {
  const { id, title, target, source, status, entities, apis, logic } = record;
  return {
    id,
    title,
    target,
    source,
    status,
    counts: {
      paths: record.pathCount,
      operations: record.operationCount,
      entities: record.entityCount,
      apiMappings: record.apiCount,
      logicEntities: logic.entities.length,
      relations: logic.relations.length,
      stateMachines: record.stateMachineCount,
      rules: record.ruleCount,
      apiDependencies: logic.apiDependencies.length,
    },
    modules: [...new Set(apis.flatMap((api) => (api.module ? [api.module] : [])))],
    entities: entities.map((entity) => entity.name),
    logicEntities: logic.entities.map((entity) => entity.name),
    stateMachines: logic.stateMachines.map(({ subject, field, states }) => ({
      subject,
      field,
      states: states.map((state) => state.name),
    })),
  };
}

function resolvePointer(doc: Record<string, unknown>, ref: string): unknown {
  try {
    return decodeURIComponent(ref.slice(2))
      .split("/")
      .reduce<unknown>((node, encodedKey) => {
        const key = encodedKey.replaceAll("~1", "/").replaceAll("~0", "~");
        if (node && typeof node === "object" && Object.hasOwn(node, key)) {
          return (node as Record<string, unknown>)[key];
        }
        return undefined;
      }, doc);
  } catch {
    return undefined;
  }
}

function dereference(
  value: unknown,
  doc: Record<string, unknown>,
  seen: ReadonlySet<string>,
  budget: { remaining: number },
  depth = 0,
): unknown {
  if (depth > 80) return value;
  const walk = (item: unknown) => dereference(item, doc, seen, budget, depth + 1);
  if (Array.isArray(value)) return value.map(walk);
  if (!isObject(value)) return value;
  const { $ref, ...siblings } = value;
  if (
    typeof $ref === "string" &&
    $ref.startsWith("#/") &&
    seen.size < MAX_REF_DEPTH &&
    !seen.has($ref) &&
    budget.remaining > 0
  ) {
    const target = resolvePointer(doc, $ref);
    if (isObject(target)) {
      budget.remaining--;
      return dereference(
        { ...target, ...siblings },
        doc,
        new Set([...seen, $ref]),
        budget,
        depth + 1,
      );
    }
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
}

export function pagePathItems(doc: Record<string, unknown>, query: ModelPageQuery) {
  const paths = isObject(doc.paths) ? doc.paths : {};
  const page = pageOf(
    Object.entries(paths).map(([path, item]) => ({ path, item })),
    query,
  );
  const budget = { remaining: MAX_REF_RESOLUTIONS_PER_PAGE };
  return {
    total: page.total,
    items: page.items.map(({ path, item }) => ({
      path,
      item: dereference(item, doc, new Set(), budget),
    })),
  };
}
