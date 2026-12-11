import { isObject } from "./model-values.js";
import { normalizeWorkspaceRelativePath } from "./scope.js";
import { SOURCE_HTTP_METHODS, SOURCE_MODEL_ENUMS } from "./types.js";
import type {
  ApiSourceMapping,
  CodeLocation,
  LogicApiDependency,
  LogicEntity,
  LogicRelation,
  LogicRule,
  LogicStateMachine,
} from "./types.js";

const MAX_LINE = 20_000_000;
const MAX_LINE_SPAN = 10_000;
const MAX_ROUTE_LENGTH = 512;
const MAX_FILE_LENGTH = 4096;
const MAX_PROBLEMS = 50;
const NAME = 200;
const TEXT = 2000;
const API_ITEMS = 100;
const LOCATIONS = 100;
const FIELDS = 200;
const STATES = 100;
const TRANSITIONS = 500;
const RULE_APIS = 50;

type ProblemSink = string[] | { add(message: string): void };

function report(problems: ProblemSink, message: string): void {
  if (Array.isArray(problems)) problems.push(message);
  else problems.add(message);
}

export function normalizeRoute(value: string): string {
  const route = value.trim();
  return route.startsWith("/") && route.length <= MAX_ROUTE_LENGTH && !/\s|\p{Cc}/u.test(route)
    ? route
    : "";
}

export function normalizeLocation(
  raw: unknown,
  where: string,
  workspaceRoot: string,
  problems: ProblemSink,
): CodeLocation | undefined {
  if (!isObject(raw)) {
    report(problems, `${where} 必须提供 file 和 line。`);
    return undefined;
  }
  const file =
    typeof raw.file === "string" && raw.file.length <= MAX_FILE_LENGTH
      ? normalizeWorkspaceRelativePath(raw.file, workspaceRoot)
      : undefined;
  if (!file) report(problems, `${where}.file 必须指向工作区内的文件。`);
  const { line, endLine } = raw;
  if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1 || line > MAX_LINE) {
    report(problems, `${where}.line 必须是从 1 开始的整数行号。`);
    return undefined;
  }
  if (
    endLine !== undefined &&
    (typeof endLine !== "number" ||
      !Number.isSafeInteger(endLine) ||
      endLine < line ||
      endLine > MAX_LINE ||
      endLine - line > MAX_LINE_SPAN)
  ) {
    report(problems, `${where}.endLine 必须是不小于 line、跨度不超过 ${MAX_LINE_SPAN} 的整数。`);
    return undefined;
  }
  return file ? { file, line, ...(endLine === undefined ? {} : { endLine }) } : undefined;
}

export class SourceValidation {
  readonly errors: string[] = [];
  private omitted = 0;

  constructor(readonly root: string) {}

  get count() {
    return this.errors.length + this.omitted;
  }

  add(message: string): void {
    if (this.errors.length < MAX_PROBLEMS) this.errors.push(message);
    else this.omitted++;
  }

  messages(): string[] {
    return this.omitted ? [...this.errors, `另有 ${this.omitted} 处问题。`] : this.errors;
  }

  object(value: unknown, where: string): Record<string, unknown> {
    if (isObject(value)) return value;
    this.add(`${where} 必须是对象。`);
    return {};
  }

  text(value: unknown, where: string, limit = NAME): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.length > limit || value.includes("\u0000")) {
      this.add(`${where} 必须是最多 ${limit} 个字符的文本。`);
      return undefined;
    }
    return value.trim() || undefined;
  }

  required(value: unknown, where: string, limit = NAME): string {
    const before = this.count;
    const text = this.text(value, where, limit);
    if (!text && this.count === before) this.add(`${where} 不能为空。`);
    return text ?? "";
  }

  enum<const T extends readonly [string, ...string[]]>(value: unknown, options: T, where: string): T[number] {
    if (typeof value === "string" && options.includes(value)) return value;
    this.add(`${where} 的可选值为 ${options.join("、")}。`);
    return options[0];
  }

  list<T>(
    raw: unknown,
    where: string,
    max: number,
    parse: (item: unknown, at: string) => T,
    min = 0,
  ): T[] {
    if (!Array.isArray(raw) || raw.length < min || raw.length > max) {
      this.add(`${where} 必须是包含 ${min} 至 ${max} 项的数组。`);
      return [];
    }
    return raw.map((item, index) => parse(item, `${where}[${index}]`));
  }

  location(raw: unknown, where: string): CodeLocation {
    return normalizeLocation(raw, where, this.root, this) ?? { file: "", line: 1 };
  }

  locations(raw: unknown, where: string): CodeLocation[] {
    return this.list(raw, where, LOCATIONS, (item, at) => this.location(item, at), 1);
  }

  nameAndMeaning(raw: unknown, where: string) {
    const value = this.object(raw, where);
    return {
      name: this.required(value.name, `${where}.name`),
      meaning: this.text(value.meaning, `${where}.meaning`, TEXT),
    };
  }
}

export function parseApiMapping(
  raw: unknown,
  where: string,
  v: SourceValidation,
): ApiSourceMapping {
  const input = v.object(raw, where);
  const path = typeof input.path === "string" ? normalizeRoute(input.path) : "";
  if (!path) v.add(`${where}.path 必须是以 / 开头且不含空白的路由。`);
  const handler = v.object(input.handler, `${where}.handler`);
  return {
    method: v.enum(
      typeof input.method === "string" ? input.method.trim().toUpperCase() : input.method,
      SOURCE_HTTP_METHODS,
      `${where}.method`,
    ),
    path,
    module: v.text(input.module, `${where}.module`),
    summary: v.text(input.summary, `${where}.summary`, TEXT),
    handler: {
      name: v.required(handler.name, `${where}.handler.name`),
      location: v.location(handler.location, `${where}.handler.location`),
    },
    callChain: v.list(input.callChain, `${where}.callChain`, API_ITEMS, (raw, at) => {
      const item = v.object(raw, at);
      return {
        layer: v.enum(item.layer, SOURCE_MODEL_ENUMS.callLayer, `${at}.layer`),
        name: v.required(item.name, `${at}.name`),
        location: v.location(item.location, `${at}.location`),
        note: v.text(item.note, `${at}.note`, TEXT),
      };
    }),
    dataAccess: v.list(input.dataAccess, `${where}.dataAccess`, API_ITEMS, (raw, at) => {
      const item = v.object(raw, at);
      return {
        operation: v.enum(item.operation, SOURCE_MODEL_ENUMS.dataOperation, `${at}.operation`),
        table: v.required(item.table, `${at}.table`),
        via: v.text(item.via, `${at}.via`),
        columns:
          item.columns === undefined
            ? undefined
            : v.list(item.columns, `${at}.columns`, FIELDS, (name, field) =>
                v.required(name, field, 128),
              ),
        location: v.location(item.location, `${at}.location`),
      };
    }),
    authChecks: v.list(input.authChecks, `${where}.authChecks`, API_ITEMS, (raw, at) => {
      const item = v.object(raw, at);
      return {
        kind: v.enum(item.kind, SOURCE_MODEL_ENUMS.authKind, `${at}.kind`),
        note: v.text(item.note, `${at}.note`, TEXT),
        location: v.location(item.location, `${at}.location`),
      };
    }),
    externalCalls: v.list(input.externalCalls, `${where}.externalCalls`, API_ITEMS, (raw, at) => {
      const item = v.object(raw, at);
      return {
        kind: v.enum(item.kind, SOURCE_MODEL_ENUMS.externalKind, `${at}.kind`),
        target: v.required(item.target, `${at}.target`, TEXT),
        note: v.text(item.note, `${at}.note`, TEXT),
        location: v.location(item.location, `${at}.location`),
      };
    }),
    confidence:
      input.confidence === undefined
        ? undefined
        : v.enum(input.confidence, SOURCE_MODEL_ENUMS.confidence, `${where}.confidence`),
    notes: v.text(input.notes, `${where}.notes`, TEXT),
  };
}

export function parseEntity(raw: unknown, where: string, v: SourceValidation): LogicEntity {
  const input = v.object(raw, where);
  return {
    name: v.required(input.name, `${where}.name`),
    description: v.text(input.description, `${where}.description`, TEXT),
    table: v.text(input.table, `${where}.table`),
    owner: v.text(input.owner, `${where}.owner`),
    fields:
      input.fields === undefined
        ? undefined
        : v.list(input.fields, `${where}.fields`, FIELDS, (field, at) =>
            v.nameAndMeaning(field, at),
          ),
    locations: v.locations(input.locations, `${where}.locations`),
  };
}

export function parseRelation(raw: unknown, where: string, v: SourceValidation): LogicRelation {
  const input = v.object(raw, where);
  return {
    from: v.required(input.from, `${where}.from`),
    to: v.required(input.to, `${where}.to`),
    kind: v.required(input.kind, `${where}.kind`, 60),
    description: v.text(input.description, `${where}.description`, TEXT),
    locations: v.locations(input.locations, `${where}.locations`),
  };
}

export function parseMachine(raw: unknown, where: string, v: SourceValidation): LogicStateMachine {
  const input = v.object(raw, where);
  const states = v.list(
    input.states,
    `${where}.states`,
    STATES,
    (item, at) => v.nameAndMeaning(item, at),
    1,
  );
  const names = new Set(states.map((state) => state.name));
  if (names.size !== states.length) v.add(`${where}.states 中的状态名必须唯一。`);
  const initial = v.text(input.initial, `${where}.initial`);
  if (initial && !names.has(initial)) v.add(`${where}.initial 必须引用 states 中的状态。`);
  const transitions = v.list(input.transitions, `${where}.transitions`, TRANSITIONS, (raw, at) => {
    const item = v.object(raw, at);
    const from = v.required(item.from, `${at}.from`);
    const to = v.required(item.to, `${at}.to`);
    if (!names.has(from) || !names.has(to)) v.add(`${at} 必须引用 states 中的状态。`);
    return {
      from,
      to,
      trigger: v.text(item.trigger, `${at}.trigger`, TEXT),
      guard: v.text(item.guard, `${at}.guard`, TEXT),
      effect: v.text(item.effect, `${at}.effect`, TEXT),
      locations: v.locations(item.locations, `${at}.locations`),
    };
  });
  return {
    subject: v.required(input.subject, `${where}.subject`),
    field: v.text(input.field, `${where}.field`),
    description: v.text(input.description, `${where}.description`, TEXT),
    initial,
    states,
    transitions,
    locations: v.locations(input.locations, `${where}.locations`),
  };
}

export function parseRule(raw: unknown, where: string, v: SourceValidation): LogicRule {
  const input = v.object(raw, where);
  return {
    id: v.required(input.id, `${where}.id`, 80),
    kind: v.enum(input.kind, SOURCE_MODEL_ENUMS.ruleKind, `${where}.kind`),
    subject: v.required(input.subject, `${where}.subject`),
    statement: v.required(input.statement, `${where}.statement`, 4000),
    apis:
      input.apis === undefined
        ? undefined
        : v.list(input.apis, `${where}.apis`, RULE_APIS, (item, at) =>
            v.required(item, at, MAX_ROUTE_LENGTH + 10),
          ),
    note: v.text(input.note, `${where}.note`, TEXT),
    locations: v.locations(input.locations, `${where}.locations`),
  };
}

export function parseDependency(
  raw: unknown,
  where: string,
  v: SourceValidation,
): LogicApiDependency {
  const input = v.object(raw, where);
  return {
    from: v.required(input.from, `${where}.from`, MAX_ROUTE_LENGTH + 10),
    to: v.required(input.to, `${where}.to`, MAX_ROUTE_LENGTH + 10),
    kind: v.enum(input.kind, SOURCE_MODEL_ENUMS.dependencyKind, `${where}.kind`),
    description: v.text(input.description, `${where}.description`, TEXT),
    locations: v.locations(input.locations, `${where}.locations`),
  };
}
