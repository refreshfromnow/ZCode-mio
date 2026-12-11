import { isObject } from "./model-values.js";
import type { ApiSourceMapping, ModelPage, ModelPageQuery } from "./types.js";

const MAX_READ_CHARACTERS = 60_000;
const MAX_PREVIEW_STRING = 4_000;

function slicePage<T>(matching: readonly T[], query: ModelPageQuery): ModelPage<T> {
  const size = Math.max(1, Math.trunc(query.pageSize));
  const start = (Math.max(1, Math.trunc(query.page)) - 1) * size;
  return { total: matching.length, items: matching.slice(start, start + size) };
}

export function pageOf<T>(items: readonly T[], query: ModelPageQuery): ModelPage<T> {
  const search = query.search?.trim().toLowerCase();
  return slicePage(
    search ? items.filter((item) => JSON.stringify(item)?.toLowerCase().includes(search)) : items,
    query,
  );
}

export function pageApiMappings(
  apis: readonly ApiSourceMapping[],
  query: ModelPageQuery & { module?: string },
): ModelPage<ApiSourceMapping> {
  const module = query.module?.trim().toLowerCase();
  return pageOf(module ? apis.filter((api) => api.module?.toLowerCase() === module) : apis, query);
}

export function compactForModel(value: unknown): unknown {
  if (typeof value === "string" && value.length > MAX_PREVIEW_STRING) {
    return `${value.slice(0, MAX_PREVIEW_STRING)}…（省略 ${value.length - MAX_PREVIEW_STRING} 个字符）`;
  }
  if (Array.isArray(value)) return value.map(compactForModel);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, compactForModel(item)]),
    );
  }
  return value;
}

export function boundedJson(body: Record<string, unknown>): { content: string; truncated: number } {
  const compacted = compactForModel(body) as Record<string, unknown>;
  const content = JSON.stringify(compacted);
  if (content.length <= MAX_READ_CHARACTERS) return { content, truncated: 0 };
  if (Array.isArray(compacted.items)) {
    const { items, ...meta } = compacted;
    const kept: unknown[] = [];
    let remaining =
      MAX_READ_CHARACTERS - JSON.stringify({ ...meta, items: [], truncated: items.length }).length;
    for (const item of items) {
      remaining -= JSON.stringify(item).length + 1;
      if (remaining < 0) break;
      kept.push(item);
    }
    const truncated = items.length - kept.length;
    const page = JSON.stringify({ ...meta, items: kept, truncated });
    if (page.length <= MAX_READ_CHARACTERS) return { content: page, truncated };
  }
  const preview = content.slice(0, Math.floor(MAX_READ_CHARACTERS / 3));
  const truncated = content.length - preview.length;
  return { content: JSON.stringify({ preview, truncated }), truncated };
}
