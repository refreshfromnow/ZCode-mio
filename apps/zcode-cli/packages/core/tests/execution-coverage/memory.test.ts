import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createMessageId,
  createPartId,
  createRootTraceContext,
  createSessionId,
} from "@zcode/contracts";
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
        "[Fact: Failed memory write must be excluded.]",
        "error",
      ),
    );
    const abandonedId = await persistWrite(
      store,
      sessionId,
      "coverage-memory-abandoned",
      join(memoryRoot, "abandoned.md"),
      "[Fact: Abandoned memory write must be excluded.]",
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
    expect(coverageGapText(report!)).toContain('GET "/v1/static-catalog"');
    expect(report?.facts).not.toContain("Superseded absolute memory fact.");
    expect(report?.facts).not.toContain("Sibling memory fact must be excluded.");
    expect(report?.facts).not.toContain("Traversal memory fact must be excluded.");
    expect(report?.facts).not.toContain("Failed memory write must be excluded.");
    expect(report?.facts).not.toContain("Abandoned memory write must be excluded.");
    expect(fileSystem.readRequests).toHaveLength(readsBefore);
  });
});
