import {
  businessEntityOverflow,
  countOperations,
  danglingReferences,
  emptyLogic,
  mergeApiMappings,
  mergeBusinessEntities,
  mergeLogic,
  mergeOpenApiDraft,
  normalizeBusinessTarget,
  normalizeEntities,
  normalizeModelTitle,
  normalizeSourceSubmission,
  normalizeWorkspaceRelativePath,
  preferExplicitBusinessTarget,
  sameBusinessTarget,
  sourceOverflow,
  validateOpenApiDocument,
} from "@zcode/shared/business-modeling";
import type {
  ApiModelSubmitInput,
  BusinessModelRecord,
  BusinessModelSummary,
  ModelingSubmitOutcome,
  SourceModelSubmitInput,
} from "@zcode/shared/business-modeling";
import type { BusinessModelOrigin } from "./contract.js";

const DEFAULT_MODEL_TITLE = "业务建模";
const MAX_TARGET_LENGTH = 2048;
const MAX_SOURCE_LENGTH = 200;

export function draftBusinessModel(
  origin: BusinessModelOrigin,
  id: string,
  at: string,
): BusinessModelRecord {
  const title = normalizeModelTitle(origin.sessionTitle) || DEFAULT_MODEL_TITLE;
  return {
    id,
    workspaceKey: origin.workspaceKey,
    sessionId: origin.sessionId,
    sessionTitle: origin.sessionTitle,
    title,
    target: origin.target ?? "",
    source: origin.source ?? "",
    status: "modeling",
    openapi: { openapi: "3.0.3", info: { title, version: "1.0.0" }, paths: {} },
    entities: [],
    apis: [],
    logic: emptyLogic(),
    pathCount: 0,
    operationCount: 0,
    entityCount: 0,
    apiCount: 0,
    stateMachineCount: 0,
    ruleCount: 0,
    submissions: 0,
    createdAt: at,
    updatedAt: at,
    doneAt: null,
  };
}

export function businessModelSummary(record: BusinessModelRecord): BusinessModelSummary {
  const { openapi: _openapi, entities: _entities, apis: _apis, logic: _logic, ...summary } = record;
  return summary;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function applyApiSubmission(
  record: BusinessModelRecord,
  input: ApiModelSubmitInput,
): ModelingSubmitOutcome {
  const { openapi, info, servers, paths, components, entities } = input;
  const patch = Object.fromEntries(
    Object.entries({ info, servers, paths, components }).filter(([, value]) => value !== undefined),
  );
  if (openapi === undefined && entities === undefined && !Object.keys(patch).length) {
    return {
      ok: false,
      errors: ["请提供 openapi、info、servers、paths、components 或 entities。"],
    };
  }
  for (const [key, value] of Object.entries({ openapi, info, paths, components })) {
    if (value !== undefined && !object(value))
      return { ok: false, errors: [`${key} 必须是 JSON 对象。`] };
  }
  if (servers !== undefined && (!Array.isArray(servers) || !servers.every(object))) {
    return { ok: false, errors: ["servers 必须是 JSON 对象数组。"] };
  }
  // 后续批次先合并 openapi，再应用本批字段，保留草稿中此前提交的路径和组件。
  let base = record.openapi;
  if (object(openapi)) {
    base =
      record.submissions > 0 && input.replaceDocument !== true
        ? mergeOpenApiDraft(base, openapi)
        : openapi;
  }
  const doc = mergeOpenApiDraft(base, patch);
  const errors = validateOpenApiDocument(doc);
  let nextEntities = record.entities;
  if (entities !== undefined) {
    const normalized = normalizeEntities(entities);
    errors.push(...normalized.errors);
    nextEntities =
      input.replaceEntities === true
        ? normalized.entities
        : mergeBusinessEntities(record.entities, normalized.entities);
  }
  const overflow = businessEntityOverflow(nextEntities);
  if (overflow) errors.push(overflow);
  if (
    record.submissions === 0 &&
    openapi === undefined &&
    !Object.keys(info ?? {}).length &&
    !servers?.length &&
    !nextEntities.length &&
    !Object.keys(doc.paths as object).length &&
    !Object.keys((doc.components ?? {}) as object).length
  ) {
    errors.push("首次提交须包含接口文档、文档信息、服务器、路径、组件或业务实体。");
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    record: {
      ...record,
      openapi: doc,
      entities: nextEntities,
      pathCount: Object.keys(doc.paths as object).length,
      operationCount: countOperations(doc.paths),
      entityCount: nextEntities.length,
    },
    warnings: [],
  };
}

export function applySourceSubmission(
  record: BusinessModelRecord,
  input: SourceModelSubmitInput,
  root: string,
): ModelingSubmitOutcome {
  const normalized = normalizeSourceSubmission(input, root);
  if ("errors" in normalized) return { ok: false, errors: normalized.errors };
  const apis = mergeApiMappings(record.apis, normalized.apis);
  const logic = mergeLogic(record.logic, normalized.patch);
  const overflow = sourceOverflow(apis, logic);
  if (overflow) return { ok: false, errors: [overflow] };
  return {
    ok: true,
    record: {
      ...record,
      apis,
      logic,
      apiCount: apis.length,
      stateMachineCount: logic.stateMachines.length,
      ruleCount: logic.rules.length,
    },
    warnings: danglingReferences(apis, logic),
  };
}

export function modelSourceFiles(record: Pick<BusinessModelRecord, "apis" | "logic">): Set<string> {
  const { apis, logic } = record;
  return new Set([
    ...apis.flatMap((api) =>
      [
        api.handler,
        ...api.callChain,
        ...api.dataAccess,
        ...api.authChecks,
        ...api.externalCalls,
      ].map(({ location }) => location.file),
    ),
    ...[
      ...logic.entities,
      ...logic.relations,
      ...logic.stateMachines,
      ...logic.rules,
      ...logic.apiDependencies,
      ...logic.stateMachines.flatMap(({ transitions }) => transitions),
    ].flatMap(({ locations }) => locations.map(({ file }) => file)),
  ]);
}

export function bindSubmissionScope(
  record: BusinessModelRecord,
  origin: BusinessModelOrigin,
  input: ApiModelSubmitInput | SourceModelSubmitInput,
): ModelingSubmitOutcome {
  const target = normalizeBusinessTarget(input.target ?? "");
  const originTarget = normalizeBusinessTarget(origin.target ?? "");
  const boundTarget =
    record.target && !sameBusinessTarget(record.target, originTarget)
      ? record.target
      : preferExplicitBusinessTarget(record.target, originTarget);
  if ((input.target?.trim() && !target) || target.length > MAX_TARGET_LENGTH) {
    return { ok: false, errors: ["target 无效或过长。"] };
  }
  if (target && boundTarget && !sameBusinessTarget(target, boundTarget)) {
    return { ok: false, errors: ["该会话已有目标站点。请在该站点范围内提交。"] };
  }
  const sourceText = input.source?.trim();
  const source = sourceText
    ? normalizeWorkspaceRelativePath(sourceText, origin.workingDirectory, "scope")
    : undefined;
  if (sourceText && (!source || sourceText.length > MAX_SOURCE_LENGTH)) {
    return { ok: false, errors: ["source 必须是工作区内的源码范围，且最多 200 个字符。"] };
  }
  const boundSource = record.source || origin.source || "";
  const comparable = (value: string) =>
    /^[a-z]:[\\/]|^\\\\/i.test(origin.workingDirectory) ? value.toLowerCase() : value;
  const within = (file: string, scope: string) =>
    scope === "." ||
    comparable(file) === comparable(scope) ||
    comparable(file).startsWith(`${comparable(scope)}/`);
  if (source && boundSource && !within(source, boundSource)) {
    return { ok: false, errors: ["source 超出本次建模指定的源码范围。"] };
  }
  const scope = boundSource || source || "";
  if (scope && [...modelSourceFiles(record)].some((file) => !within(file, scope))) {
    return { ok: false, errors: ["代码位置超出本次建模指定的源码范围。"] };
  }
  return {
    ok: true,
    record: {
      ...record,
      target: preferExplicitBusinessTarget(boundTarget, target),
      source: scope,
      title: (input.title && normalizeModelTitle(input.title)) || record.title,
    },
    warnings: [],
  };
}
