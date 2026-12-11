import { basename, resolve } from "node:path";
import { SESSION_ENTRY_BUSINESS_MODELING_STATE } from "@zcode/contracts";
import {
  buildModelingBrief,
  normalizeBusinessTarget,
  preferExplicitBusinessTarget,
  sameBusinessTarget,
  scopeFromHint,
} from "@zcode/shared/business-modeling";
import type {
  ApiModelSubmitInput,
  BusinessModelChange,
  BusinessModelingSessionState,
  BusinessModelRecord,
  BusinessModelTerminalStatus,
  ModelingSubmitOutcome,
  SourceModelSubmitInput,
} from "@zcode/shared/business-modeling";
import type { AgentRuntimeInternal } from "../internal.js";
import type { AgentRuntimeConfig, AgentRuntimeDeps } from "../types.js";
import { BusinessModelingEndWhileRunningError } from "./contract.js";
import type { BusinessModelOrigin, BusinessModelingStorePort } from "./contract.js";
import { validateSubmittedSourceFiles } from "./source-files.js";
import { BUSINESS_MODELING_READ_TOOL_NAMES, createBusinessModelingTools } from "./tools.js";

const DEFAULT_TITLE = "业务建模";
const NOT_ACTIVE = "请先在主会话中运行 /modeling 开启业务建模。";
const DISABLED = "业务建模已禁用。";
const ZERO_COUNTS = {
  pathCount: 0,
  operationCount: 0,
  entityCount: 0,
  apiCount: 0,
  stateMachineCount: 0,
  ruleCount: 0,
};
const CHILD_TASK_TYPES = new Set(["subagent_child", "workflow_child", "nested_workflow_child"]);

export function inactiveBusinessModelingState(): BusinessModelingSessionState {
  return { active: false, runId: null, ...ZERO_COUNTS };
}

function activeRecordState(
  record: BusinessModelRecord,
  startedAt?: string,
): BusinessModelingSessionState {
  const {
    id: runId,
    title,
    target,
    source,
    pathCount,
    operationCount,
    entityCount,
    apiCount,
    stateMachineCount,
    ruleCount,
  } = record;
  return {
    active: true,
    runId,
    title,
    target,
    source,
    startedAt: startedAt ?? record.createdAt,
    pathCount,
    operationCount,
    entityCount,
    apiCount,
    stateMachineCount,
    ruleCount,
  };
}

export function resolveBusinessModelWorkspaceKey(
  workspacePath: string,
  workspaceIdentity?: string,
): string {
  return workspaceIdentity?.trim() || resolve(workspacePath);
}

function isChild(runtime: AgentRuntimeInternal): boolean {
  return CHILD_TASK_TYPES.has(runtime.config.taskType ?? "");
}

export function resolveRuntimeBusinessModelingReadToolIncluded(
  runtime: AgentRuntimeInternal,
): boolean {
  return runtime.businessModeling?.enabled === true;
}

export function resolveRuntimeBusinessModelingWriteToolsIncluded(
  runtime: AgentRuntimeInternal,
): boolean {
  return !isChild(runtime) && runtime.businessModeling?.writeToolsActive === true;
}

export function resolveRuntimeBusinessModelingTools(runtime: AgentRuntimeInternal) {
  if (!resolveRuntimeBusinessModelingReadToolIncluded(runtime)) return [];
  const tools = runtime.businessModeling?.tools ?? [];
  return resolveRuntimeBusinessModelingWriteToolsIncluded(runtime)
    ? tools
    : tools.filter((tool) => tool.metadata.name === BUSINESS_MODELING_READ_TOOL_NAMES[0]);
}

export async function restoreBusinessModelingOnResume(
  runtime: AgentRuntimeInternal,
): Promise<void> {
  await runtime.businessModeling?.restore();
}

export function createSessionBusinessModelingPorts(
  runtime: AgentRuntimeInternal,
  deps: AgentRuntimeDeps,
  refresh: () => void,
): SessionBusinessModeling | undefined {
  const store = deps.businessModelingStore;
  if (!store) return undefined;
  const modeling = new SessionBusinessModeling(
    runtime,
    store,
    refresh,
    deps.onBusinessModelChanged,
  );
  deps.businessModelingParent?.trackChild(modeling);
  return modeling;
}

export class SessionBusinessModeling {
  private state = inactiveBusinessModelingState();
  private generation = 0;
  private persistence = Promise.resolve();
  private scopeHint?: string;
  private readonly startedAsChild: boolean;
  private readonly children = new Set<WeakRef<SessionBusinessModeling>>();
  readonly workspaceKey: string;
  readonly tools;

  constructor(
    private readonly runtime: AgentRuntimeInternal,
    private readonly store: BusinessModelingStorePort,
    private readonly refresh: () => void,
    private readonly notify?: (change: BusinessModelChange) => void,
  ) {
    this.startedAsChild = isChild(runtime);
    const config = runtime.config;
    this.workspaceKey =
      config.businessModeling?.workspaceKey?.trim() ||
      resolveBusinessModelWorkspaceKey(
        config.workspacePath ?? runtime.workspaceRoot,
        config.workspaceIdentity ?? config.memory?.workspaceIdentity,
      );
    this.tools = createBusinessModelingTools({
      store,
      workspaceKey: this.workspaceKey,
      sessionId: runtime.sessionId,
      canRead: () => this.enabled,
      submitApi: (input, signal) => this.submit(input, signal),
      submitSource: (input, signal) => this.submit(input, signal, true),
      finish: (input) => this.disarmBusinessModeling(input.status, input.note, true),
    });
  }

  get enabled(): boolean {
    return this.runtime.config.businessModeling?.enabled !== false;
  }
  get writeToolsActive(): boolean {
    return this.enabled && this.state.active && !this.isChild();
  }
  get runId(): string | null {
    return this.state.runId;
  }
  get currentScopeHint(): string | undefined {
    return this.scopeHint;
  }

  private isChild(): boolean {
    return this.startedAsChild || isChild(this.runtime);
  }

  childBindings(): {
    config: Pick<AgentRuntimeConfig, "businessModeling">;
    deps: Pick<AgentRuntimeDeps, "businessModelingStore" | "businessModelingParent">;
  } {
    return {
      config: { businessModeling: { enabled: this.enabled, workspaceKey: this.workspaceKey } },
      deps: { businessModelingStore: this.store, businessModelingParent: this },
    };
  }

  trackChild(child: SessionBusinessModeling): void {
    for (const ref of this.children) if (!ref.deref()) this.children.delete(ref);
    this.children.add(new WeakRef(child));
  }

  getState(): BusinessModelingSessionState {
    return this.enabled ? { ...this.state } : inactiveBusinessModelingState();
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    const config = this.runtime.config;
    config.businessModeling = { ...config.businessModeling, enabled };
    this.generation++;
    if (enabled && this.state.runId && !this.openRecord(this.state.runId)) this.resetState();
    this.refresh();
    for (const ref of this.children) {
      const child = ref.deref();
      if (child) child.setEnabled(enabled);
      else this.children.delete(ref);
    }
  }

  prepareBusinessModeling(options: { scopeHint?: string } = {}) {
    if (!this.enabled) throw new Error(DISABLED);
    if (this.isChild()) throw new Error(NOT_ACTIVE);
    const scopeHint = options.scopeHint?.trim();
    if (scopeHint && scopeHint.length > 2_048) throw new Error("建模范围最多 2048 个字符。");
    const workspaceRoot = this.runtime.workspaceRoot;
    const scope = scopeFromHint(scopeHint, workspaceRoot);
    if (scopeHint && !scope.source && !scope.target)
      throw new Error("请指定有效的目标站点或工作区内的源码范围。");
    const records = this.store.list(this.workspaceKey);
    const previousTarget =
      this.state.target ||
      records.find((record) => record.sessionId === this.runtime.sessionId && record.target)
        ?.target;
    if (previousTarget && scope.target && !sameBusinessTarget(previousTarget, scope.target)) {
      throw new Error("此会话已绑定目标站点。请在新的会话中为其他站点建模。");
    }
    if (this.state.source && scope.source && this.state.source !== scope.source) {
      throw new Error("本次建模已指定源码范围。请先结束当前建模。");
    }
    const target =
      preferExplicitBusinessTarget(previousTarget ?? "", scope.target ?? "") || undefined;
    const source = scope.source || this.state.source;
    const resolvedHint = scope.target ? target : scope.source || this.scopeHint;
    const matchingRecords = records.filter(
      (record) =>
        record.sessionId === this.runtime.sessionId ||
        sameBusinessTarget(record.target, target ?? ""),
    );
    return {
      target,
      source,
      scopeHint: resolvedHint,
      briefing: buildModelingBrief({
        workspaceName: basename(workspaceRoot),
        scopeHint: resolvedHint,
        currentSessionId: this.runtime.sessionId,
        currentTarget: target,
        matchingRecords,
        otherWorkspaceRecordCount: records.length - matchingRecords.length,
      }),
    };
  }

  async armBusinessModeling(options: { scopeHint?: string } = {}) {
    const { target, source, scopeHint, briefing } = this.prepareBusinessModeling(options);
    const wasActive = this.state.active;
    if (!wasActive || target !== this.state.target || source !== this.state.source) {
      this.generation++;
      this.state = {
        ...this.state,
        active: true,
        title:
          this.state.title ?? this.runtime.config.businessModeling?.sessionTitle ?? DEFAULT_TITLE,
        target,
        source,
        startedAt: this.state.startedAt ?? this.runtime.now().toISOString(),
      };
      if (!wasActive) this.refresh();
    }
    this.scopeHint = scopeHint;
    const state = this.getState();
    await this.persist();
    if (!wasActive) this.emit("started", state);
    return { state, briefing };
  }

  async disarmBusinessModeling(
    status: BusinessModelTerminalStatus,
    note?: string,
    requireRecord = false,
  ): Promise<{
    ended: boolean;
    recordId?: string;
    record?: BusinessModelRecord;
    state: BusinessModelingSessionState;
    error?: string;
  }> {
    // 手动结束须避开回合执行及启动预留。回合内的完成工具自行归档。
    if (!requireRecord && (this.runtime.activeTurn || this.runtime.activeTurnStartReservation)) {
      throw new BusinessModelingEndWhileRunningError();
    }
    if (!this.state.active || (requireRecord && !this.writeToolsActive)) {
      return {
        ended: false,
        state: this.getState(),
        ...(requireRecord ? { error: NOT_ACTIVE } : {}),
      };
    }
    const id = this.state.runId;
    if (requireRecord && !id)
      return { ended: false, state: this.getState(), error: "请先提交业务建模内容。" };
    const result = id ? this.store.end(this.workspaceKey, id, { status, note }) : undefined;
    const state = await this.deactivate({ reason: "ended", recordId: id ?? undefined });
    return {
      ended: true,
      recordId: id ?? undefined,
      state,
      ...(result?.ok ? { record: result.record } : {}),
      ...(result?.ok === false ? { error: result.error } : {}),
    };
  }

  async handleExternalClosed(recordId: string): Promise<void> {
    if (this.state.runId === recordId) await this.deactivate();
  }

  async restore(): Promise<void> {
    if (this.isChild()) return;
    const generation = this.generation;
    const entries = await this.runtime.sessionStore?.sessionEntries?.({
      sessionID: this.runtime.sessionId,
      type: SESSION_ENTRY_BUSINESS_MODELING_STATE,
    });
    if (generation !== this.generation) return;
    const state = entries?.at(-1)?.data as Partial<BusinessModelingSessionState> | undefined;
    if (state?.active !== true || (state.runId !== null && typeof state.runId !== "string")) return;
    if (state.runId !== null) {
      const record = this.openRecord(state.runId);
      if (!record) return;
      this.state = activeRecordState(
        record,
        typeof state.startedAt === "string" ? state.startedAt : undefined,
      );
    } else {
      this.state = {
        ...inactiveBusinessModelingState(),
        active: true,
        title: typeof state.title === "string" ? state.title : undefined,
        target:
          typeof state.target === "string" ? normalizeBusinessTarget(state.target) : undefined,
        source: typeof state.source === "string" ? state.source : undefined,
        startedAt: typeof state.startedAt === "string" ? state.startedAt : undefined,
      };
    }
    this.generation++;
    this.refresh();
  }

  persistAfterSessionCreation(): Promise<void> {
    return this.state.active ? this.persist(true) : Promise.resolve();
  }

  private async submit(
    input: ApiModelSubmitInput | SourceModelSubmitInput,
    signal?: AbortSignal,
    source = false,
  ): Promise<ModelingSubmitOutcome> {
    if (!this.writeToolsActive) return { ok: false, errors: [NOT_ACTIVE] };
    const generation = this.generation;
    const { runtime } = this;
    if (source) {
      const errors = await validateSubmittedSourceFiles(input, runtime.workspaceRoot, signal);
      if (errors.length) return { ok: false, errors };
    }
    const session = await runtime.sessionStore?.getSession(runtime.sessionId);
    signal?.throwIfAborted();
    if (generation !== this.generation || !this.writeToolsActive)
      return { ok: false, errors: [NOT_ACTIVE] };
    const origin: BusinessModelOrigin = {
      workspaceKey: this.workspaceKey,
      sessionId: runtime.sessionId,
      workingDirectory: runtime.workspaceRoot,
      sessionTitle:
        session?.title || runtime.config.businessModeling?.sessionTitle || DEFAULT_TITLE,
      target: this.state.target,
      source: this.state.source,
    };
    const outcome = source
      ? this.store.submitSource(origin, this.state.runId, input)
      : this.store.submitApi(origin, this.state.runId, input);
    if (outcome.ok) {
      const state = activeRecordState(outcome.record, this.state.startedAt);
      this.state = state;
      await this.persist();
      this.emit("submitted", state, outcome.record.id);
    } else if (this.state.runId && !this.openRecord(this.state.runId)) {
      await this.deactivate();
    }
    return outcome;
  }

  private openRecord(id: string): BusinessModelRecord | undefined {
    const record = this.store.getRecord(this.workspaceKey, id);
    return record?.status === "modeling" && record.sessionId === this.runtime.sessionId
      ? record
      : undefined;
  }

  private resetState(): void {
    this.generation++;
    this.scopeHint = undefined;
    this.state = inactiveBusinessModelingState();
  }

  private async deactivate(change?: { reason: "ended"; recordId?: string }) {
    this.resetState();
    this.refresh();
    const state = this.getState();
    await this.persist();
    if (change) this.emit(change.reason, state, change.recordId);
    return state;
  }

  private persist(sessionCreated = false): Promise<void> {
    const { sessionId, sessionPersisted, sessionStore, now } = this.runtime;
    if ((!sessionCreated && !sessionPersisted) || !sessionStore?.saveSessionEntry)
      return Promise.resolve();
    const timestamp = now().getTime();
    const entry = {
      id: `${sessionId}:business-modeling`,
      sessionID: sessionId,
      type: SESSION_ENTRY_BUSINESS_MODELING_STATE,
      touchSession: false,
      time: { created: timestamp, updated: timestamp },
      data: { ...this.state },
    };
    this.persistence = this.persistence
      .catch(() => undefined)
      .then(() => sessionStore.saveSessionEntry?.(entry));
    return this.persistence;
  }

  private emit(
    reason: BusinessModelChange["reason"],
    state: BusinessModelingSessionState,
    recordId?: string,
  ): void {
    this.notify?.({ reason, sessionId: this.runtime.sessionId, recordId, state });
  }
}
