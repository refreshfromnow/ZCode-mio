import { serializedBytes, upsert } from "./model-values.js";
import {
  normalizeLocation,
  normalizeRoute,
  parseApiMapping,
  parseDependency,
  parseEntity,
  parseMachine,
  parseRelation,
  parseRule,
  SourceValidation,
} from "./source-validation.js";
import { BUSINESS_LOGIC_SECTIONS, SOURCE_HTTP_METHODS } from "./types.js";
import type {
  ApiSourceMapping,
  BusinessLogicModel,
  CodeLocation,
  SourceModelSubmitInput,
} from "./types.js";

export { normalizeLocation, normalizeRoute };

const MAX_APIS_PER_CALL = 50;
const MAX_LOGIC_ROWS_PER_CALL = 100;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = {
  entities: 300,
  relations: 600,
  stateMachines: 100,
  rules: 1_000,
  apiDependencies: 1_000,
};
const MAX_APIS = 5_000;

export function normalizeApiMapping(
  raw: unknown,
  where: number | string,
  workspaceRoot: string,
  problems: Parameters<typeof normalizeLocation>[3],
): ApiSourceMapping | undefined {
  const validator = new SourceValidation(workspaceRoot);
  const api = parseApiMapping(raw, typeof where === "number" ? `apis[${where}]` : where, validator);
  for (const message of validator.messages()) {
    if (Array.isArray(problems)) problems.push(message);
    else problems.add(message);
  }
  return validator.count ? undefined : api;
}

export function normalizeSourceSubmission(
  input: SourceModelSubmitInput,
  workspaceRoot: string,
):
  | { apis: ApiSourceMapping[]; patch: Partial<BusinessLogicModel>; source: string }
  | { errors: string[] } {
  const v = new SourceValidation(workspaceRoot);
  const logic = input.logic === undefined ? {} : v.object(input.logic, "logic");
  for (const key of Object.keys(logic)) {
    if (!Object.hasOwn(MAX_ROWS, key)) v.add(`logic.${key} 不是有效的业务逻辑类别。`);
  }
  const section = <T>(
    key: keyof BusinessLogicModel,
    parse: (item: unknown, at: string, v: SourceValidation) => T,
  ) => {
    if (input[key] !== undefined && Object.hasOwn(logic, key)) v.add(`请仅提交一次 ${key}。`);
    const raw = input[key] === undefined ? logic[key] : input[key];
    return raw === undefined
      ? undefined
      : v.list(raw, key, MAX_LOGIC_ROWS_PER_CALL, (item, at) => parse(item, at, v));
  };
  const apis =
    input.apis === undefined
      ? []
      : v.list(input.apis, "apis", MAX_APIS_PER_CALL, (item, at) => parseApiMapping(item, at, v));
  const patch: Partial<BusinessLogicModel> = {
    entities: section("entities", parseEntity),
    relations: section("relations", parseRelation),
    stateMachines: section("stateMachines", parseMachine),
    rules: section("rules", parseRule),
    apiDependencies: section("apiDependencies", parseDependency),
  };
  const source = v.text(input.source, "source") ?? "";
  if (!v.count && !apis.length && !BUSINESS_LOGIC_SECTIONS.some((key) => patch[key]?.length)) {
    v.add("请提交至少一条 API 源码映射或业务逻辑记录。");
  }
  return v.count ? { errors: v.messages() } : { apis, patch, source };
}

export function apiMappingKey(api: { method: string; path: string }): string {
  return `${api.method.toUpperCase()} ${api.path}`;
}

export function mergeApiMappings(
  base: readonly ApiSourceMapping[],
  incoming: readonly ApiSourceMapping[],
) {
  return upsert(base, incoming, apiMappingKey);
}

export function emptyLogic(): BusinessLogicModel {
  return { entities: [], relations: [], stateMachines: [], rules: [], apiDependencies: [] };
}

export function mergeLogic(
  base: BusinessLogicModel,
  patch: Partial<BusinessLogicModel>,
): BusinessLogicModel {
  const linkKey = ({ from, to, kind }: { from: string; to: string; kind: string }) =>
    JSON.stringify([from, to, kind]);
  return {
    entities: upsert(base.entities, patch.entities ?? [], (item) => item.name),
    relations: upsert(base.relations, patch.relations ?? [], linkKey),
    stateMachines: upsert(base.stateMachines, patch.stateMachines ?? [], (item) => item.subject),
    rules: upsert(base.rules, patch.rules ?? [], (item) => item.id),
    apiDependencies: upsert(base.apiDependencies, patch.apiDependencies ?? [], linkKey),
  };
}

export function sourceOverflow(
  apis: readonly ApiSourceMapping[],
  logic: BusinessLogicModel,
): string | undefined {
  if (apis.length > MAX_APIS) return `API 源码映射超过 ${MAX_APIS} 项。`;
  for (const key of BUSINESS_LOGIC_SECTIONS) {
    if (logic[key].length > MAX_ROWS[key]) return `${key} 超过 ${MAX_ROWS[key]} 项。`;
  }
  if (serializedBytes({ apis, logic }) > MAX_SOURCE_BYTES) return "源码模型超过 2 MB。";
  return undefined;
}

function apiReference(value: string): string | undefined {
  const match = /^([a-z]+)\s+(\/\S*)$/i.exec(value.trim());
  const method = match?.[1]?.toUpperCase();
  return match && SOURCE_HTTP_METHODS.some((name) => name === method)
    ? `${method} ${match[2]}`
    : undefined;
}

export function danglingReferences(
  apis: readonly ApiSourceMapping[],
  logic: BusinessLogicModel,
): string[] {
  const entities = new Set(logic.entities.map((entity) => entity.name));
  const knownApis = new Set(apis.map(apiMappingKey));
  const missingEntities = new Set(
    logic.relations.flatMap(({ from, to }) => [from, to]).filter((name) => !entities.has(name)),
  );
  const missingApis = new Set(
    [
      ...logic.rules.flatMap(({ apis }) => apis ?? []),
      ...logic.apiDependencies.flatMap(({ from, to }) => [from, to]),
      ...logic.stateMachines.flatMap(({ transitions }) =>
        transitions.flatMap(({ trigger }) => (trigger && apiReference(trigger) ? [trigger] : [])),
      ),
    ].filter((reference) => !knownApis.has(apiReference(reference) ?? reference)),
  );
  function warning(label: string, missing: Set<string>): string[] {
    return missing.size
      ? [`${label}中尚未提交的引用（${missing.size} 项）：${[...missing].slice(0, 5).join("、")}。`]
      : [];
  }
  return [...warning("业务实体", missingEntities), ...warning("API 源码映射", missingApis)];
}

export function formatCodeLocation({ file, line, endLine }: CodeLocation): string {
  return `${file}:${line}${endLine === undefined ? "" : `-${endLine}`}`;
}
