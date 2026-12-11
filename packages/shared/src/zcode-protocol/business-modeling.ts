import { z } from "zod";
import { SOURCE_HTTP_METHODS } from "../business-modeling/index.js";
import { zcodeWorkspaceRefSchema } from "../zcode-protocol-legacy-types.js";

const id = z.string().trim().min(1);
const text = z.string();
const note = z.string().max(2_000);
const count = z.number().int().nonnegative();
const date = z.iso.datetime();
const status = z.enum(["modeling", "done", "manual", "failed"]);
const format = z.enum(["json", "yaml", "record", "markdown"]);
const location = z.strictObject({
  file: id,
  line: z.number().int().positive(),
  endLine: z.number().int().positive().optional(),
});
const locations = z.array(location).min(1);
const namedMeaning = z.strictObject({ name: id, meaning: text.optional() });
const description = text.optional();
const scoped = { workspace: zcodeWorkspaceRefSchema };
const session = { ...scoped, sessionId: id };
const recordKey = { ...scoped, id };
const counts = {
  pathCount: count,
  operationCount: count,
  entityCount: count,
  apiCount: count,
  stateMachineCount: count,
  ruleCount: count,
};

const entity = z.strictObject({
  name: id,
  description,
  fields: z.array(z.strictObject({ name: id, type: text.optional(), description })).optional(),
  relations: z.array(z.strictObject({ target: id, kind: text.optional(), description })).optional(),
});

const api = z.strictObject({
  method: z.enum(SOURCE_HTTP_METHODS),
  path: id,
  module: text.optional(),
  summary: text.optional(),
  handler: z.strictObject({ name: id, location }),
  callChain: z.array(
    z.strictObject({
      layer: z.enum(["service", "repository", "util", "middleware", "other"]),
      name: id,
      location,
      note: note.optional(),
    }),
  ),
  dataAccess: z.array(
    z.strictObject({
      operation: z.enum(["read", "write"]),
      table: id,
      columns: z.array(text).optional(),
      via: text.optional(),
      location,
    }),
  ),
  authChecks: z.array(
    z.strictObject({
      kind: z.enum(["authentication", "authorization", "ownership", "other"]),
      note: note.optional(),
      location,
    }),
  ),
  externalCalls: z.array(
    z.strictObject({
      kind: z.enum(["http", "rpc", "mq", "cache", "file", "other"]),
      target: id,
      note: note.optional(),
      location,
    }),
  ),
  confidence: z.enum(["verified", "inferred"]).optional(),
  notes: text.optional(),
});

const logic = z.strictObject({
  entities: z.array(
    z.strictObject({
      name: id,
      description,
      table: text.optional(),
      owner: text.optional(),
      fields: z.array(namedMeaning).optional(),
      locations,
    }),
  ),
  relations: z.array(z.strictObject({ from: id, to: id, kind: id, description, locations })),
  stateMachines: z.array(
    z.strictObject({
      subject: id,
      field: text.optional(),
      description,
      states: z.array(namedMeaning),
      initial: text.optional(),
      locations,
      transitions: z.array(
        z.strictObject({
          from: id,
          to: id,
          trigger: text.optional(),
          guard: text.optional(),
          effect: text.optional(),
          locations,
        }),
      ),
    }),
  ),
  rules: z.array(
    z.strictObject({
      id,
      kind: z.enum(["precondition", "postcondition", "invariant", "ownership"]),
      subject: id,
      statement: id,
      apis: z.array(id).optional(),
      note: note.optional(),
      locations,
    }),
  ),
  apiDependencies: z.array(
    z.strictObject({
      from: id,
      to: id,
      kind: z.enum(["calls", "requires", "triggers", "mutates", "other"]),
      description,
      locations,
    }),
  ),
});

export const zcodeBusinessModelSummarySchema = z.strictObject({
  id,
  workspaceKey: id,
  sessionId: id,
  sessionTitle: text,
  title: id,
  target: text,
  source: text,
  status,
  ...counts,
  submissions: count,
  createdAt: date,
  updatedAt: date,
  doneAt: date.nullable(),
  error: text.optional(),
});
export const zcodeBusinessModelRecordSchema = zcodeBusinessModelSummarySchema.extend({
  openapi: z.record(text, z.unknown()),
  entities: z.array(entity),
  apis: z.array(api),
  logic,
});
export const zcodeBusinessModelEventSchema = z
  .strictObject({ ...counts })
  .partial()
  .extend({
    at: date,
    kind: z.enum(["created", "submitted", "done", "manual", "failed"]),
    note: note.optional(),
  });
export const zcodeBusinessModelFiltersSchema = z
  .strictObject({ status, search: text, target: text, sessionId: id })
  .partial();
export const zcodeBusinessModelingSessionStateSchema = z.strictObject({
  ...counts,
  active: z.boolean(),
  runId: id.nullable(),
  title: text.optional(),
  target: text.optional(),
  source: text.optional(),
  startedAt: date.optional(),
});

const state = zcodeBusinessModelingSessionStateSchema;
const sessionState = { sessionId: id, state };
const scopeHint = z.string().trim().min(1).max(2_048);

export const zcodeSessionStartBusinessModelingParamsSchema = z.strictObject({
  ...session,
  scopeHint: scopeHint.optional(),
});
export const zcodeSessionStartBusinessModelingResultSchema = z.strictObject({
  ...sessionState,
  queued: z.boolean(),
});
export const zcodeSessionEndBusinessModelingParamsSchema = z.strictObject({
  ...session,
  note: note.optional(),
});
export const zcodeSessionEndBusinessModelingResultSchema = z.strictObject({
  ...sessionState,
  ended: z.boolean(),
  recordId: id.optional(),
});
export const zcodeSessionGetBusinessModelingStateParamsSchema = z.strictObject(session);
export const zcodeSessionGetBusinessModelingStateResultSchema = z.strictObject(sessionState);
export const zcodeWorkspaceBusinessModelsListParamsSchema = z.strictObject({
  ...scoped,
  filters: zcodeBusinessModelFiltersSchema.optional(),
});
export const zcodeWorkspaceBusinessModelsListResultSchema = z.strictObject({
  items: z.array(zcodeBusinessModelSummarySchema),
});
export const zcodeWorkspaceBusinessModelsGetParamsSchema = z.strictObject(recordKey);
export const zcodeWorkspaceBusinessModelsGetResultSchema = z.strictObject({
  record: zcodeBusinessModelRecordSchema,
  events: z.array(zcodeBusinessModelEventSchema),
});
export const zcodeWorkspaceBusinessModelsEndParamsSchema = z.strictObject({
  ...recordKey,
  note: note.optional(),
});
export const zcodeWorkspaceBusinessModelsEndResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), record: zcodeBusinessModelRecordSchema }),
  z.strictObject({ ok: z.literal(false), error: text }),
]);
export const zcodeWorkspaceBusinessModelsDeleteParamsSchema = z.strictObject(recordKey);
export const zcodeWorkspaceBusinessModelsDeleteResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), deletedId: id }),
  z.strictObject({ ok: z.literal(false), error: text }),
]);
export const zcodeWorkspaceBusinessModelsExportParamsSchema = z.strictObject({
  ...recordKey,
  format,
});
export const zcodeWorkspaceBusinessModelsExportResultSchema = z.strictObject({
  filename: id,
  mimeType: id,
  content: text,
});
export const zcodeWorkspaceUpdateBusinessModelingPreferencesParamsSchema = z.strictObject({
  ...scoped,
  preferences: z.strictObject({ enabled: z.boolean() }),
});
export const zcodeWorkspaceUpdateBusinessModelingPreferencesResultSchema = z.strictObject({
  ...scoped,
  enabled: z.boolean(),
  updatedSessionCount: count,
});
export const zcodeWorkspaceBusinessModelsChangedSchema = z.strictObject({
  ...scoped,
  reason: z.enum(["started", "submitted", "ended", "deleted", "preferences"]),
  recordId: id.optional(),
  sessionId: id.optional(),
  state: state.optional(),
});
export type ZCodeWorkspaceBusinessModelsChanged = z.infer<
  typeof zcodeWorkspaceBusinessModelsChangedSchema
>;

export const businessModelingProtocolMethods = {
  sessionStartBusinessModeling: "session/startBusinessModeling",
  sessionEndBusinessModeling: "session/endBusinessModeling",
  sessionGetBusinessModelingState: "session/getBusinessModelingState",
  workspaceBusinessModelsList: "workspace/businessModels/list",
  workspaceBusinessModelsGet: "workspace/businessModels/get",
  workspaceBusinessModelsEnd: "workspace/businessModels/end",
  workspaceBusinessModelsDelete: "workspace/businessModels/delete",
  workspaceBusinessModelsExport: "workspace/businessModels/export",
  workspaceUpdateBusinessModelingPreferences: "workspace/updateBusinessModelingPreferences",
} as const;

export const businessModelingMethodContracts = {
  [businessModelingProtocolMethods.sessionStartBusinessModeling]: {
    params: zcodeSessionStartBusinessModelingParamsSchema,
    result: zcodeSessionStartBusinessModelingResultSchema,
  },
  [businessModelingProtocolMethods.sessionEndBusinessModeling]: {
    params: zcodeSessionEndBusinessModelingParamsSchema,
    result: zcodeSessionEndBusinessModelingResultSchema,
  },
  [businessModelingProtocolMethods.sessionGetBusinessModelingState]: {
    params: zcodeSessionGetBusinessModelingStateParamsSchema,
    result: zcodeSessionGetBusinessModelingStateResultSchema,
  },
  [businessModelingProtocolMethods.workspaceBusinessModelsList]: {
    params: zcodeWorkspaceBusinessModelsListParamsSchema,
    result: zcodeWorkspaceBusinessModelsListResultSchema,
  },
  [businessModelingProtocolMethods.workspaceBusinessModelsGet]: {
    params: zcodeWorkspaceBusinessModelsGetParamsSchema,
    result: zcodeWorkspaceBusinessModelsGetResultSchema,
  },
  [businessModelingProtocolMethods.workspaceBusinessModelsEnd]: {
    params: zcodeWorkspaceBusinessModelsEndParamsSchema,
    result: zcodeWorkspaceBusinessModelsEndResultSchema,
  },
  [businessModelingProtocolMethods.workspaceBusinessModelsDelete]: {
    params: zcodeWorkspaceBusinessModelsDeleteParamsSchema,
    result: zcodeWorkspaceBusinessModelsDeleteResultSchema,
  },
  [businessModelingProtocolMethods.workspaceBusinessModelsExport]: {
    params: zcodeWorkspaceBusinessModelsExportParamsSchema,
    result: zcodeWorkspaceBusinessModelsExportResultSchema,
  },
  [businessModelingProtocolMethods.workspaceUpdateBusinessModelingPreferences]: {
    params: zcodeWorkspaceUpdateBusinessModelingPreferencesParamsSchema,
    result: zcodeWorkspaceUpdateBusinessModelingPreferencesResultSchema,
  },
} as const;
