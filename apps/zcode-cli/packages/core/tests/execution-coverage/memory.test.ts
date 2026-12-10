import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createMessageId,
  createPartId,
  createRootTraceContext,
  createSessionId,
} from "@zcode/contracts";
import { systemReminderAttachmentEntry } from "../../src/agent/message-history.js";
import {
  coverageGapText,
  readExecutionCoverage,
} from "../../src/runtime/execution-coverage/contract.js";
import { MemoryFileSystem } from "../memory-test-utils.js";
import { createRecordingMessageStore } from "../runtime-output-token-continuation-test-helpers.js";
import { createTestAgentRuntime } from "../test-agent-runtime.js";
import { createTestSessionEventStore } from "../test-event-store.js";
import { createTestModelFactory } from "../test-runtime-model.js";

const COVERAGE_REQUEST = "Review API coverage for https://api.example.test";

async function persistWrite(
  store: ReturnType<typeof createRecordingMessageStore>,
  sessionId: ReturnType<typeof createSessionId>,
  name: string,
  filePath: string,
  content: string,
  status: "completed" | "error" = "completed",
  pathField: "file_path" | "path" = "file_path",
): Promise<ReturnType<typeof createMessageId>> {
  const messageId = createMessageId(name);
  await store.saveMessage({
    id: messageId,
    sessionID: sessionId,
    role: "assistant",
    time: { created: store.savedMessages.length + 1 },
  });
  await store.savePart({
    id: createPartId(),
    messageID: messageId,
    sessionID: sessionId,
    type: "tool",
    callID: `call-${messageId}`,
    tool: "Write",
    state: {
      status,
      input: { [pathField]: filePath, content },
      ...(status === "completed"
        ? { output: "File written." }
        : { error: { name: "Error", message: "Recorded failed write" } }),
    },
  });
  return messageId;
}

describe("execution coverage memory from persisted native writes", () => {
  it("reads a URL-less goal through the trace for continuations and preserves direct request scope", async () => {
    const sessionId = createSessionId("coverage-trace-goal-objective");
    const store = createRecordingMessageStore();
    const goalReads: string[] = [];
    Object.assign(store, {
      async readTarget(input: { sessionID: string }) {
        goalReads.push(input.sessionID);
        return {
          sessionID: input.sessionID,
          targetID: "coverage-trace-goal",
          objective: "/goal Review this service's API coverage.",
          summaryTitle: null,
          status: "active",
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          time: { created: 1, updated: 1 },
        };
      },
    });

    const messageId = createMessageId("coverage-trace-goal-history");
    await store.saveMessage({
      id: messageId,
      sessionID: sessionId,
      role: "assistant",
      time: { created: 1 },
    });
    await store.savePart({
      id: createPartId(),
      messageID: messageId,
      sessionID: sessionId,
      type: "tool",
      callID: "coverage-trace-goal-fetch",
      tool: "WebFetch",
      state: {
        status: "completed",
        input: { url: "https://api.example.test/v1/items" },
        output: { statusCode: 200 },
      },
    });

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        compact: { enabled: false },
        mode: "yolo",
        modelSelection: { providerId: "test", modelId: "model" },
        modelStreaming: "off",
        titleGeneration: { enabled: false },
      },
      {
        eventStore: createTestSessionEventStore(),
        modelFactory: createTestModelFactory({}),
        sessionStore: store as never,
      },
    );
    const traceContext = createRootTraceContext({ sessionId });
    const readGoalFromTrace = vi.spyOn(runtime, "readSessionTargetForContext");

    const continuationReport = await readExecutionCoverage(
      runtime as never,
      "The runtime is continuing the active task.",
      traceContext,
    );

    expect(goalReads).toEqual([sessionId]);
    expect(readGoalFromTrace).toHaveBeenCalledTimes(1);
    expect(readGoalFromTrace).toHaveBeenCalledWith(traceContext);
    expect(
      continuationReport?.businessLines.flatMap(({ domains }) =>
        domains.map(({ hostname }) => hostname),
      ),
    ).toEqual(["api.example.test"]);
    expect(continuationReport?.businessLines[0]?.domains[0]?.endpoints).toContainEqual(
      expect.objectContaining({ method: "GET", path: "/v1/items", tested: true }),
    );
    const directReport = await readExecutionCoverage(
      runtime as never,
      "Review API coverage for https://direct.separate.test.",
      traceContext,
    );

    expect(
      directReport?.businessLines.flatMap(({ domains }) => domains.map(({ hostname }) => hostname)),
    ).toEqual(["direct.separate.test"]);
    expect(goalReads).toEqual([sessionId]);
    expect(readGoalFromTrace).toHaveBeenCalledTimes(1);
  });

  it("does not use the project index or relevant-memory attachment for assets, todos, or facts", async () => {
    const sessionId = createSessionId("coverage-ignore-recalled-memory");
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        compact: { enabled: false },
        mode: "yolo",
        modelSelection: { providerId: "test", modelId: "model" },
        modelStreaming: "off",
        titleGeneration: { enabled: false },
      },
      {
        eventStore: createTestSessionEventStore(),
        modelFactory: createTestModelFactory({}),
      },
    );
    Object.assign(runtime, {
      memoryIndexContent:
        "[Fact: Project index fact must be ignored.]\n[Intent: Project index todo must be ignored.]\nReference only: https://index-only.example.test/v1/index",
    });
    runtime.messageHistory.addEntries([
      systemReminderAttachmentEntry(
        "relevant_memory",
        "[Fact: Recalled memory fact must be ignored.]\n[Intent: Recalled memory todo must be ignored.]\nGET https://recalled-only.example.test/v1/recalled",
      ),
      {
        message: {
          role: "user",
          content:
            "GET https://old-host.example.test/v1/legacy\n[Intent: Old compact todo must be ignored.]\n[Fact: Old compact fact must be ignored.]",
        },
        metadata: {
          source: "legacy_synthetic",
          compactBoundary: { boundaryId: "coverage-memory-compact-boundary" },
        },
      },
    ]);

    const report = await readExecutionCoverage(
      runtime as never,
      COVERAGE_REQUEST,
      createRootTraceContext({ sessionId }),
    );

    expect(
      report?.businessLines.flatMap(({ domains }) => domains.map(({ hostname }) => hostname)),
    ).toEqual(["api.example.test"]);
    expect(JSON.stringify(report)).not.toContain("index-only.example.test");
    expect(JSON.stringify(report)).not.toContain("recalled-only.example.test");
    expect(JSON.stringify(report)).not.toContain("old-host.example.test");
    expect(report?.facts).not.toContain("Project index fact must be ignored.");
    expect(report?.facts).not.toContain("Recalled memory fact must be ignored.");
    expect(report?.facts).not.toContain("Old compact fact must be ignored.");
    expect(report?.openIntents).not.toContain("Project index todo must be ignored.");
    expect(report?.openIntents).not.toContain("Recalled memory todo must be ignored.");
    expect(report?.openIntents).not.toContain("Old compact todo must be ignored.");
  });

  it("uses the latest absolute and cwd-relative writes within memoryRoot only", async () => {
    const sessionId = createSessionId("coverage-memory-write-history");
    const store = createRecordingMessageStore();
    const fileSystem = new MemoryFileSystem({});
    const workspaceRoot = resolve(tmpdir(), "zcode-coverage-memory-fixture");
    const memoryRoot = join(workspaceRoot, ".codex", "memories");
    const absoluteMemoryPath = join(memoryRoot, "absolute.md");
    const relativeAbsoluteMemoryPath = relative(workspaceRoot, absoluteMemoryPath);
    const relativeMemoryPath = relative(workspaceRoot, join(memoryRoot, "relative.md"));
    const siblingPath = join(workspaceRoot, ".codex", "memories-sibling", "absolute.md");
    const traversalPath = ".codex/memories/../outside/traversal.md";
    const keptIds: ReturnType<typeof createMessageId>[] = [];

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        compact: { enabled: false },
        mode: "yolo",
        modelSelection: { providerId: "test", modelId: "model" },
        modelStreaming: "off",
        titleGeneration: { enabled: false },
        workingDirectory: workspaceRoot,
      },
      {
        eventStore: createTestSessionEventStore(),
        fileSystemPort: fileSystem,
        modelFactory: createTestModelFactory({}),
        sessionStore: store as never,
      },
    );
    Object.assign(runtime, { memoryRoot, workingDirectory: workspaceRoot, workspaceRoot });
    await runtime.ensureSessionPersistedForExternalActivity("Persisted memory coverage setup");

    const targetId = createMessageId("coverage-memory-branch-target");
    await store.saveMessage({
      id: targetId,
      sessionID: sessionId,
      role: "user",
      time: { created: 1 },
    });
    keptIds.push(targetId);
    keptIds.push(
      await persistWrite(
        store,
        sessionId,
        "coverage-memory-absolute-old",
        absoluteMemoryPath,
        "[Fact: Superseded absolute memory fact.]",
      ),
    );
    keptIds.push(
      await persistWrite(
        store,
        sessionId,
        "coverage-memory-absolute-new",
        relativeAbsoluteMemoryPath,
        "[Fact: Latest absolute memory fact.]\n[Intent: Verify the static catalog endpoint.]\nGET https://api.example.test/v1/static-catalog",
        "completed",
        "path",
      ),
    );
    keptIds.push(
      await persistWrite(
        store,
        sessionId,
        "coverage-memory-relative",
        relativeMemoryPath,
        "[Fact: Current relative memory fact.]",
      ),
    );
    keptIds.push(
      await persistWrite(
        store,
        sessionId,
        "coverage-memory-sibling",
        siblingPath,
        "[Fact: Sibling memory fact must be excluded.]",
      ),
    );
    keptIds.push(
      await persistWrite(
        store,
        sessionId,
        "coverage-memory-traversal",
        traversalPath,
        "[Fact: Traversal memory fact must be excluded.]",
      ),
    );
    keptIds.push(
      await persistWrite(
        store,
        sessionId,
        "coverage-memory-failed",
        join(memoryRoot, "failed.md"),
        "[Fact: Failed memory write must be excluded.]\n[Intent: Failed memory todo must be excluded.]\nGET https://api.example.test/v1/failed-memory",
        "error",
      ),
    );
    const abandonedId = await persistWrite(
      store,
      sessionId,
      "coverage-memory-abandoned",
      join(memoryRoot, "abandoned.md"),
      "[Fact: Abandoned memory write must be excluded.]\n[Intent: Abandoned memory todo must be excluded.]\nGET https://api.example.test/v1/abandoned-memory",
    );
    const branchCutId = createMessageId("coverage-memory-branch-cut");
    await store.saveMessage({
      id: branchCutId,
      sessionID: sessionId,
      role: "assistant",
      time: { created: store.savedMessages.length + 1 },
    });
    await store.updateSession({
      id: sessionId,
      revert: {
        targetMessageID: targetId,
        keptMessageIDs: keptIds,
        branchCutAfterMessageID: branchCutId,
      },
    });

    expect(store.savedMessages.some((message: any) => message.id === abandonedId)).toBe(true);
    const readsBefore = fileSystem.readRequests.length;
    const report = await readExecutionCoverage(
      runtime as never,
      COVERAGE_REQUEST,
      createRootTraceContext({ sessionId }),
    );

    expect(report).toBeDefined();
    expect(report?.facts).toContain("Latest absolute memory fact.");
    expect(report?.facts).toContain("Current relative memory fact.");
    expect(report?.openIntents).toContain("Verify the static catalog endpoint.");
    expect(report?.businessLines[0]?.domains[0]?.endpoints).toContainEqual(
      expect.objectContaining({ method: "GET", path: "/v1/static-catalog", tested: false }),
    );
    const targetsText = coverageGapText(report!, "targets");
    expect(targetsText).toContain('GET "/v1/static-catalog"');
    expect(targetsText).toContain("Verify the static catalog endpoint.");
    expect(targetsText).not.toContain("covered domains");
    expect(targetsText).not.toContain("Latest absolute memory fact.");
    expect(report?.facts).not.toContain("Superseded absolute memory fact.");
    expect(report?.facts).not.toContain("Sibling memory fact must be excluded.");
    expect(report?.facts).not.toContain("Traversal memory fact must be excluded.");
    expect(report?.facts).not.toContain("Failed memory write must be excluded.");
    expect(report?.facts).not.toContain("Abandoned memory write must be excluded.");
    expect(report?.openIntents).not.toContain("Failed memory todo must be excluded.");
    expect(report?.openIntents).not.toContain("Abandoned memory todo must be excluded.");
    const memoryEndpointPaths = report?.businessLines[0]?.domains[0]?.endpoints.map(
      ({ path }) => path,
    );
    expect(memoryEndpointPaths).not.toContain("/v1/failed-memory");
    expect(memoryEndpointPaths).not.toContain("/v1/abandoned-memory");
    expect(fileSystem.readRequests).toHaveLength(readsBefore);
  });
});
