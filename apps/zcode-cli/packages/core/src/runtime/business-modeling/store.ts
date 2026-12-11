import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { stringify } from "yaml";
import {
  exportBusinessModel,
  normalizeBusinessTarget,
  sameBusinessTarget,
} from "@zcode/shared/business-modeling";
import type {
  ApiModelSubmitInput,
  BusinessModelEvent,
  BusinessModelExportFormat,
  BusinessModelFilters,
  BusinessModelRecord,
  BusinessModelSummary,
  BusinessModelTerminalStatus,
  ModelingSubmitOutcome,
  SourceModelSubmitInput,
} from "@zcode/shared/business-modeling";
import type {
  BusinessModelCloseResult,
  BusinessModelDetails,
  BusinessModelingStorePort,
  BusinessModelOrigin,
} from "./contract.js";
import {
  applyApiSubmission,
  applySourceSubmission,
  bindSubmissionScope,
  businessModelSummary,
  draftBusinessModel,
} from "./record-draft.js";

const DATABASE_NAME = "business-models.db";
const NOT_FOUND = "找不到此工作区中的业务建模记录。";
const MAX_NOTE_LENGTH = 2000;
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS business_models (
    id TEXT PRIMARY KEY,
    workspace_key TEXT NOT NULL,
    session_id TEXT NOT NULL,
    target TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('modeling', 'done', 'manual', 'failed')),
    updated_at TEXT NOT NULL,
    search_text TEXT NOT NULL,
    summary TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS business_models_workspace ON business_models (workspace_key, updated_at DESC, id);
  CREATE INDEX IF NOT EXISTS business_models_session ON business_models (workspace_key, session_id);
  CREATE INDEX IF NOT EXISTS business_models_target ON business_models (workspace_key, target);
  CREATE INDEX IF NOT EXISTS business_models_status ON business_models (workspace_key, status);
  CREATE UNIQUE INDEX IF NOT EXISTS business_models_active ON business_models (workspace_key, session_id)
    WHERE status = 'modeling';
  CREATE TABLE IF NOT EXISTS business_model_events (
    sequence INTEGER PRIMARY KEY,
    record_id TEXT NOT NULL REFERENCES business_models(id) ON DELETE CASCADE,
    event TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS business_model_events_record ON business_model_events (record_id, sequence);
`;

export function businessModelDatabasePath(dataRoot: string): string {
  return join(dataRoot, DATABASE_NAME);
}

function eventFor(
  record: BusinessModelRecord,
  kind: BusinessModelEvent["kind"],
  note?: string,
): BusinessModelEvent {
  const {
    updatedAt: at,
    pathCount,
    operationCount,
    entityCount,
    apiCount,
    stateMachineCount,
    ruleCount,
  } = record;
  return {
    at,
    kind,
    note,
    pathCount,
    operationCount,
    entityCount,
    apiCount,
    stateMachineCount,
    ruleCount,
  };
}

export class BusinessModelStore implements BusinessModelingStorePort {
  private connection?: DatabaseSync;
  private closed = false;

  constructor(private readonly filename: string | (() => string)) {}

  private get db(): DatabaseSync {
    if (this.closed) throw new Error("业务建模数据库已关闭。");
    if (this.connection) return this.connection;
    const filename = typeof this.filename === "string" ? this.filename : this.filename();
    if (filename !== ":memory:") mkdirSync(dirname(filename), { recursive: true });
    const connection = new DatabaseSync(filename);
    try {
      connection.exec(
        "PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;",
      );
      connection.exec(SCHEMA);
      this.connection = connection;
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  close(): void {
    this.connection?.close();
    this.connection = undefined;
    this.closed = true;
  }

  list(workspaceKey: string, filters: BusinessModelFilters = {}): BusinessModelSummary[] {
    const predicates = ["workspace_key = ?"];
    const parameters = [workspaceKey];
    for (const [column, value] of [
      ["status", filters.status],
      ["session_id", filters.sessionId],
    ] as const) {
      if (value === undefined) continue;
      predicates.push(`${column} = ?`);
      parameters.push(value);
    }
    const target =
      filters.target === undefined ? undefined : normalizeBusinessTarget(filters.target);
    const search = filters.search?.trim().toLowerCase();
    if (search) {
      predicates.push("instr(search_text, ?) > 0");
      parameters.push(search);
    }
    return this.db
      .prepare(`SELECT target, summary FROM business_models WHERE ${predicates.join(" AND ")}
      ORDER BY updated_at DESC, rowid DESC`)
      .all(...parameters)
      // 裸主机与显式 URL 可表示同一站点，统一使用范围比较规则。
      .filter(
        (row) =>
          target === undefined || row.target === target ||
          sameBusinessTarget(String(row.target), target),
      )
      .map((row) => JSON.parse(String(row.summary)) as BusinessModelSummary);
  }

  getRecord(workspaceKey: string, id: string): BusinessModelRecord | undefined {
    const row = this.db
      .prepare("SELECT body FROM business_models WHERE workspace_key = ? AND id = ?")
      .get(workspaceKey, id);
    return row && (JSON.parse(String(row.body)) as BusinessModelRecord | undefined);
  }

  get(workspaceKey: string, id: string): BusinessModelDetails | undefined {
    return this.transaction("DEFERRED", () => {
      const record = this.getRecord(workspaceKey, id);
      if (!record) return undefined;
      const events = this.db
        .prepare("SELECT event FROM business_model_events WHERE record_id = ? ORDER BY sequence")
        .all(id)
        .map((row) => JSON.parse(String(row.event)) as BusinessModelEvent);
      return { record, events };
    });
  }

  submitApi(
    origin: BusinessModelOrigin,
    runId: string | null,
    input: ApiModelSubmitInput,
  ): ModelingSubmitOutcome {
    return this.submit(origin, runId, input, (record) => applyApiSubmission(record, input));
  }

  submitSource(
    origin: BusinessModelOrigin,
    runId: string | null,
    input: SourceModelSubmitInput,
  ): ModelingSubmitOutcome {
    return this.submit(origin, runId, input, (record) =>
      applySourceSubmission(record, input, origin.workingDirectory),
    );
  }

  private submit(
    origin: BusinessModelOrigin,
    runId: string | null,
    input: ApiModelSubmitInput | SourceModelSubmitInput,
    apply: (record: BusinessModelRecord) => ModelingSubmitOutcome,
  ): ModelingSubmitOutcome {
    return this.transaction("IMMEDIATE", () => {
      const at = new Date().toISOString();
      const active =
        runId === null
          ? this.db
              .prepare(
                "SELECT id FROM business_models WHERE workspace_key = ? AND session_id = ? AND status = 'modeling'",
              )
              .get(origin.workspaceKey, origin.sessionId)
          : { id: runId };
      const id = active && String(active.id);
      const previous = id ? this.getRecord(origin.workspaceKey, id) : undefined;
      if (
        id &&
        (!previous || previous.sessionId !== origin.sessionId || previous.status !== "modeling")
      ) {
        return { ok: false, errors: ["此会话的业务建模记录已结束或不可用。"] };
      }
      const current = previous ?? draftBusinessModel(origin, randomUUID(), at);
      const updated = apply(current);
      if (!updated.ok) return updated;
      const scoped = bindSubmissionScope(updated.record, origin, input);
      if (!scoped.ok) return scoped;
      const record = { ...scoped.record, submissions: current.submissions + 1, updatedAt: at };
      this.write(record);
      if (!previous) this.addEvent(record.id, eventFor(current, "created"));
      this.addEvent(
        record.id,
        eventFor(record, "submitted", input.note?.trim().slice(0, MAX_NOTE_LENGTH)),
      );
      return { ok: true, record, warnings: updated.warnings };
    });
  }

  end(
    workspaceKey: string,
    id: string,
    options: { status?: BusinessModelTerminalStatus; note?: string } = {},
  ): BusinessModelCloseResult {
    return this.transaction("IMMEDIATE", () => {
      const previous = this.getRecord(workspaceKey, id);
      if (!previous) return { ok: false, error: NOT_FOUND };
      if (previous.status !== "modeling") return { ok: true, record: previous, changed: false };
      const timestamp = new Date().toISOString();
      const status = options.status ?? "manual";
      const note = options.note?.trim().slice(0, MAX_NOTE_LENGTH);
      const record: BusinessModelRecord = {
        ...previous,
        status,
        doneAt: timestamp,
        updatedAt: timestamp,
        ...(status === "failed" && note ? { error: note } : {}),
      };
      this.write(record);
      this.addEvent(id, eventFor(record, status, note));
      return { ok: true, record, changed: true };
    });
  }

  delete(
    workspaceKey: string,
    id: string,
  ): { ok: true; deletedId: string } | { ok: false; error: string } {
    const result = this.db
      .prepare("DELETE FROM business_models WHERE workspace_key = ? AND id = ?")
      .run(workspaceKey, id);
    return result.changes ? { ok: true, deletedId: id } : { ok: false, error: NOT_FOUND };
  }

  export(workspaceKey: string, id: string, format: BusinessModelExportFormat) {
    const record = this.getRecord(workspaceKey, id);
    return record && exportBusinessModel(record, format, { stringifyYaml: stringify });
  }

  private write(record: BusinessModelRecord): void {
    this.db
      .prepare(`INSERT INTO business_models
      (id, workspace_key, session_id, target, status, updated_at, search_text, summary, body)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET target = excluded.target, status = excluded.status,
      updated_at = excluded.updated_at, search_text = excluded.search_text, summary = excluded.summary, body = excluded.body`)
      .run(
        record.id,
        record.workspaceKey,
        record.sessionId,
        record.target,
        record.status,
        record.updatedAt,
        [record.title, record.target, record.source, record.sessionTitle].join("\n").toLowerCase(),
        JSON.stringify(businessModelSummary(record)),
        JSON.stringify(record),
      );
  }

  private addEvent(id: string, event: BusinessModelEvent): void {
    this.db
      .prepare("INSERT INTO business_model_events (record_id, event) VALUES (?, ?)")
      .run(id, JSON.stringify(event));
  }

  private transaction<T>(mode: "DEFERRED" | "IMMEDIATE", perform: () => T): T {
    const db = this.db;
    db.exec(`BEGIN ${mode}`);
    try {
      const result = perform();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
