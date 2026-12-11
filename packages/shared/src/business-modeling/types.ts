export type BusinessModelStatus = "modeling" | "done" | "manual" | "failed";
export type BusinessModelExportFormat = "json" | "yaml" | "record" | "markdown";
export type BusinessModelTerminalStatus = Exclude<BusinessModelStatus, "modeling">;

export interface CodeLocation {
  file: string;
  line: number;
  endLine?: number;
}

export interface BusinessModelField {
  name: string;
  type?: string;
  description?: string;
}

export interface BusinessModelRelation {
  target: string;
  kind?: string;
  description?: string;
}

export interface BusinessModelEntity {
  name: string;
  description?: string;
  fields?: BusinessModelField[];
  relations?: BusinessModelRelation[];
}

export const SOURCE_HTTP_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
  "TRACE",
  "ANY",
] as const;

export const SOURCE_MODEL_ENUMS = {
  callLayer: ["service", "repository", "util", "middleware", "other"],
  dataOperation: ["read", "write"],
  authKind: ["authentication", "authorization", "ownership", "other"],
  externalKind: ["http", "rpc", "mq", "cache", "file", "other"],
  confidence: ["verified", "inferred"],
  ruleKind: ["precondition", "postcondition", "invariant", "ownership"],
  dependencyKind: ["calls", "requires", "triggers", "mutates", "other"],
} as const;

export interface CallStep {
  layer: (typeof SOURCE_MODEL_ENUMS.callLayer)[number];
  name: string;
  location: CodeLocation;
  note?: string;
}

export interface DataAccess {
  operation: (typeof SOURCE_MODEL_ENUMS.dataOperation)[number];
  table: string;
  columns?: string[];
  via?: string;
  location: CodeLocation;
}

export interface AuthCheck {
  kind: (typeof SOURCE_MODEL_ENUMS.authKind)[number];
  note?: string;
  location: CodeLocation;
}

export interface ExternalCall {
  kind: (typeof SOURCE_MODEL_ENUMS.externalKind)[number];
  target: string;
  note?: string;
  location: CodeLocation;
}

export interface ApiSourceMapping {
  method: string;
  path: string;
  module?: string;
  summary?: string;
  handler: { name: string; location: CodeLocation };
  callChain: CallStep[];
  dataAccess: DataAccess[];
  authChecks: AuthCheck[];
  externalCalls: ExternalCall[];
  confidence?: (typeof SOURCE_MODEL_ENUMS.confidence)[number];
  notes?: string;
}

export interface LogicEntity {
  name: string;
  description?: string;
  table?: string;
  owner?: string;
  fields?: Array<{ name: string; meaning?: string }>;
  locations: CodeLocation[];
}

export interface LogicRelation {
  from: string;
  to: string;
  kind: string;
  description?: string;
  locations: CodeLocation[];
}

export interface LogicTransition {
  from: string;
  to: string;
  trigger?: string;
  guard?: string;
  effect?: string;
  locations: CodeLocation[];
}

export interface LogicStateMachine {
  subject: string;
  field?: string;
  description?: string;
  initial?: string;
  states: Array<{ name: string; meaning?: string }>;
  transitions: LogicTransition[];
  locations: CodeLocation[];
}

export interface LogicRule {
  id: string;
  kind: (typeof SOURCE_MODEL_ENUMS.ruleKind)[number];
  subject: string;
  statement: string;
  apis?: string[];
  note?: string;
  locations: CodeLocation[];
}

export interface LogicApiDependency {
  from: string;
  to: string;
  kind: (typeof SOURCE_MODEL_ENUMS.dependencyKind)[number];
  description?: string;
  locations: CodeLocation[];
}

export interface BusinessLogicModel {
  entities: LogicEntity[];
  relations: LogicRelation[];
  stateMachines: LogicStateMachine[];
  rules: LogicRule[];
  apiDependencies: LogicApiDependency[];
}

export const BUSINESS_LOGIC_SECTIONS = [
  "entities",
  "relations",
  "stateMachines",
  "rules",
  "apiDependencies",
] as const satisfies readonly (keyof BusinessLogicModel)[];

export interface BusinessModelCounts {
  pathCount: number;
  operationCount: number;
  entityCount: number;
  apiCount: number;
  stateMachineCount: number;
  ruleCount: number;
}

export interface BusinessModelSummary extends BusinessModelCounts {
  id: string;
  workspaceKey: string;
  sessionId: string;
  sessionTitle: string;
  title: string;
  target: string;
  source: string;
  status: BusinessModelStatus;
  submissions: number;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
  error?: string;
}

export interface BusinessModelRecord extends BusinessModelSummary {
  openapi: Record<string, unknown>;
  entities: BusinessModelEntity[];
  apis: ApiSourceMapping[];
  logic: BusinessLogicModel;
}

export interface BusinessModelEvent extends Partial<BusinessModelCounts> {
  at: string;
  kind: "created" | "submitted" | BusinessModelTerminalStatus;
  note?: string;
}

export interface BusinessModelFilters {
  status?: BusinessModelStatus;
  search?: string;
  target?: string;
  sessionId?: string;
}

export interface BusinessModelingSessionState extends BusinessModelCounts {
  active: boolean;
  runId: string | null;
  title?: string;
  target?: string;
  source?: string;
  startedAt?: string;
}

export interface BusinessModelChange {
  reason: "started" | "submitted" | "ended" | "deleted" | "preferences";
  recordId?: string;
  sessionId?: string;
  state?: BusinessModelingSessionState;
}

interface SubmitMetadata {
  title?: string;
  target?: string;
  source?: string;
  note?: string;
}

export interface ApiModelSubmitInput extends SubmitMetadata {
  openapi?: unknown;
  replaceDocument?: boolean;
  info?: Record<string, unknown>;
  servers?: Record<string, unknown>[];
  paths?: unknown;
  components?: unknown;
  entities?: unknown;
  replaceEntities?: boolean;
}

export interface SourceModelSubmitInput extends SubmitMetadata {
  apis?: unknown;
  logic?: unknown;
  entities?: unknown;
  relations?: unknown;
  stateMachines?: unknown;
  rules?: unknown;
  apiDependencies?: unknown;
}

export type ModelingSubmitOutcome =
  | { ok: true; record: BusinessModelRecord; warnings: string[] }
  | { ok: false; errors: string[] };
export type SourceSubmitOutcome = ModelingSubmitOutcome;

export interface BusinessModelExport {
  filename: string;
  mimeType: string;
  content: string;
}

export interface ModelPageQuery {
  search?: string;
  page: number;
  pageSize: number;
}

export interface ModelPage<T> {
  total: number;
  items: T[];
}
