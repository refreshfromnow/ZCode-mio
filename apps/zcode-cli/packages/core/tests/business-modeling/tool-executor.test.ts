import { afterEach, describe, expect, it } from "vitest";
import { basename, dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTurnId,
} from "@zcode/contracts";
import { SOURCE_MODEL_ENUMS } from "@zcode/shared/business-modeling";
import { PermissionService, defaultPermissionConfig } from "../../src/permission/service.js";
import { createToolExecutor } from "../../src/tool/executor.js";
import type { ToolExecutionResult } from "../../src/tool/types.js";
import type { ToolRegistry } from "../../src/tool/registry.js";
import { BusinessModelStore } from "../../src/runtime/business-modeling/store.js";
import { createTestAgentRuntime } from "../test-agent-runtime.js";
import { createTestSessionEventStore } from "../test-event-store.js";

const WORKSPACE_KEY = "workspace-business-modeling-executor";
const TEMP_DIRECTORY_PREFIX = "zcode-business-modeling-tool-executor-";
const LOGIC_SECTIONS = [
  "entities",
  "relations",
  "stateMachines",
  "rules",
  "apiDependencies",
] as const;
const stores: BusinessModelStore[] = [];
const temporaryDirectories: string[] = [];

interface JsonSchema {
  type?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  required?: string[];
  enum?: unknown[];
  minItems?: number;
}

interface TestHarness {
  execute(name: string, input: unknown): Promise<ToolExecutionResult>;
  registry: ToolRegistry;
  store: BusinessModelStore;
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of temporaryDirectories.splice(0)) {
    removeTemporaryWorkspaceSafely(directory);
  }
});

async function createHarness(): Promise<TestHarness> {
  const directory = mkdtempSync(join(tmpdir(), TEMP_DIRECTORY_PREFIX));
  temporaryDirectories.push(directory);
  mkdirSync(join(directory, "src"), { recursive: true });
  writeFileSync(
    join(directory, "src", "orders.ts"),
    "export function listOrders() { return []; }\nexport function createOrder() {}\n",
    "utf8",
  );

  const store = new BusinessModelStore(join(directory, "business-models.sqlite"));
  stores.push(store);

  const sessionId = createSessionId("business-modeling-tool-executor");
  const turnId = createTurnId("business-modeling-tool-executor-turn");
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      mode: "yolo",
      workingDirectory: directory,
      workspacePath: directory,
      titleGeneration: { enabled: false },
      businessModeling: {
        workspaceKey: WORKSPACE_KEY,
        sessionTitle: "Shop business model",
      },
    },
    {
      eventStore: createTestSessionEventStore(),
      businessModelingStore: store,
    },
  );
  await runtime.startBusinessModeling();
  const registry = runtime.getToolRegistry();
  const traceContext = createRootTraceContext({ sessionId, turnId });
  const executor = createToolExecutor({
    emitEvent: async () => {},
    permissionService: new PermissionService(defaultPermissionConfig),
    registry,
    sessionId,
    turnId,
    traceContext,
  });
  let callIndex = 0;

  return {
    execute: (name, input) =>
      executor.execute(
        { id: createToolCallId(`business-modeling-executor-${++callIndex}`), input, name },
        { traceContext },
      ),
    registry,
    store,
  };
}

function removeTemporaryWorkspaceSafely(directory: string): void {
  const resolvedTempRoot = realpathSync(tmpdir());
  const resolvedDirectory = realpathSync(directory);
  const sameParent =
    process.platform === "win32"
      ? dirname(resolvedDirectory).toLowerCase() === resolvedTempRoot.toLowerCase()
      : dirname(resolvedDirectory) === resolvedTempRoot;

  if (!sameParent || !basename(resolvedDirectory).startsWith(TEMP_DIRECTORY_PREFIX)) {
    throw new Error("Refusing to remove an unexpected business-modeling test directory.");
  }

  rmSync(resolvedDirectory, { recursive: true, force: true });
}

function schema(value: unknown): JsonSchema {
  expect(value).toBeTypeOf("object");
  return value as JsonSchema;
}

function properties(value: JsonSchema): Record<string, JsonSchema> {
  return value.properties ?? {};
}

function property(value: JsonSchema, name: string): JsonSchema {
  const result = properties(value)[name];
  expect(result, `expected schema property ${name}`).toBeDefined();
  return schema(result);
}

function item(value: JsonSchema): JsonSchema {
  expect(value.type).toBe("array");
  return schema(value.items);
}

function required(value: JsonSchema): string[] {
  return value.required ?? [];
}

function expectJsonStringSuccess(result: ToolExecutionResult): Record<string, unknown> {
  expect(result.success).toBe(true);
  expect(result.output).toBeTypeOf("string");
  return JSON.parse(result.output as string) as Record<string, unknown>;
}

function expectBusinessFailure(result: ToolExecutionResult, reason: RegExp): void {
  expect(result.success).toBe(false);
  expect(result.error?.code).toBe("400");
  expect(result.error?.message).toMatch(reason);
  expect(result.error?.message).toMatch(/[\u3400-\u9fff]/u);
  expect(result.error?.message).not.toMatch(/runtimeOutputSchema validation/i);
  expect(result.modelContent).toMatch(/^<tool_use_error>[\s\S]*<\/tool_use_error>$/u);
  expect(result.modelContent).toMatch(reason);
  expect(result.modelContent).not.toMatch(/runtimeOutputSchema validation/i);
}

function location(file = "src/orders.ts", line = 1) {
  return { file, line };
}

function apiSourceMapping(method: string, path: string) {
  return {
    method,
    path,
    module: "orders",
    summary: `Manage orders with ${method}`,
    confidence: "verified",
    handler: {
      name: method === "GET" ? "listOrders" : "createOrder",
      location: location("src/orders.ts", method === "GET" ? 1 : 2),
    },
    callChain: [{ layer: "service", name: "orderService", location: location() }],
    dataAccess: [
      { operation: method === "GET" ? "read" : "write", table: "orders", location: location() },
    ],
    authChecks: [{ kind: "authorization", note: "Check order access", location: location() }],
    externalCalls: [{ kind: "http", target: "pricing", location: location() }],
  };
}

function openApiDocument() {
  return {
    openapi: "3.1.0",
    info: { title: "Shop API", version: "1.0.0" },
    paths: {
      "/orders": {
        get: { responses: { "200": { description: "Order list" } } },
        post: { responses: { "201": { description: "Order created" } } },
      },
    },
  };
}

describe("business-modeling tool executor contracts", () => {
  it("registers the nested API, source, read, and completion schemas", async () => {
    const { registry } = await createHarness();
    expect(
      registry
        .list()
        .filter((name) =>
          ["api_model_read", "api_model_submit", "source_model_submit", "api_model_done"].includes(
            name,
          ),
        ),
    ).toEqual(["api_model_read", "api_model_submit", "source_model_submit", "api_model_done"]);

    const readSchema = schema(registry.get("api_model_read")?.inputSchema);
    expect(property(readSchema, "part").enum).toEqual(
      expect.arrayContaining(["overview", "apis", "logic"]),
    );
    expect(property(readSchema, "section").enum).toEqual(LOGIC_SECTIONS);

    const apiSchema = schema(registry.get("api_model_submit")?.inputSchema);
    expect(property(apiSchema, "info").type).toBe("object");
    expect(item(property(apiSchema, "servers")).type).toBe("object");
    expect(property(apiSchema, "replaceDocument").type).toBe("boolean");
    expect(property(apiSchema, "replaceEntities").type).toBe("boolean");
    const apiEntities = item(property(apiSchema, "entities"));
    expect(properties(apiEntities)).toEqual(
      expect.objectContaining({
        name: expect.objectContaining({ type: "string" }),
        fields: expect.objectContaining({ type: "array" }),
        relations: expect.objectContaining({ type: "array" }),
      }),
    );
    expect(required(apiEntities)).toContain("name");
    expect(required(item(property(apiEntities, "fields")))).toContain("name");
    expect(required(item(property(apiEntities, "relations")))).toContain("target");

    const sourceSchema = schema(registry.get("source_model_submit")?.inputSchema);
    const sourceProperties = properties(sourceSchema);
    const apiMapping = item(property(sourceSchema, "apis"));
    expect(properties(apiMapping)).toEqual(
      expect.objectContaining({
        method: expect.objectContaining({ type: "string" }),
        path: expect.objectContaining({ type: "string" }),
        handler: expect.objectContaining({ type: "object" }),
        callChain: expect.objectContaining({ type: "array" }),
        dataAccess: expect.objectContaining({ type: "array" }),
        authChecks: expect.objectContaining({ type: "array" }),
        externalCalls: expect.objectContaining({ type: "array" }),
      }),
    );
    expect(required(apiMapping)).toEqual(
      expect.arrayContaining([
        "method",
        "path",
        "handler",
        "callChain",
        "dataAccess",
        "authChecks",
        "externalCalls",
      ]),
    );
    const handler = property(apiMapping, "handler");
    expect(required(handler)).toEqual(expect.arrayContaining(["name", "location"]));
    const handlerLocation = property(handler, "location");
    expect(required(handlerLocation)).toEqual(expect.arrayContaining(["file", "line"]));

    const callChainItem = item(property(apiMapping, "callChain"));
    const dataAccessItem = item(property(apiMapping, "dataAccess"));
    const authCheckItem = item(property(apiMapping, "authChecks"));
    const externalCallItem = item(property(apiMapping, "externalCalls"));
    const ruleItem = item(property(sourceSchema, "rules"));
    const dependencyItem = item(property(sourceSchema, "apiDependencies"));
    const enumContracts = [
      [property(apiMapping, "confidence"), SOURCE_MODEL_ENUMS.confidence],
      [property(callChainItem, "layer"), SOURCE_MODEL_ENUMS.callLayer],
      [property(dataAccessItem, "operation"), SOURCE_MODEL_ENUMS.dataOperation],
      [property(authCheckItem, "kind"), SOURCE_MODEL_ENUMS.authKind],
      [property(externalCallItem, "kind"), SOURCE_MODEL_ENUMS.externalKind],
      [property(ruleItem, "kind"), SOURCE_MODEL_ENUMS.ruleKind],
      [property(dependencyItem, "kind"), SOURCE_MODEL_ENUMS.dependencyKind],
    ] as const;
    for (const [enumSchema, expectedValues] of enumContracts) {
      expect(enumSchema.enum).toEqual(expectedValues);
    }

    const nestedLogic = schema(sourceProperties.logic);
    for (const section of LOGIC_SECTIONS) {
      const topLevelTable = property(sourceSchema, section);
      const nestedTable = property(nestedLogic, section);
      expect(topLevelTable.type).toBe("array");
      expect(nestedTable.type).toBe("array");
      expect(topLevelTable).toEqual(nestedTable);
    }
    const sourceEntity = item(property(sourceSchema, "entities"));
    expect(required(sourceEntity)).toEqual(expect.arrayContaining(["name", "locations"]));
    expect(required(item(property(sourceEntity, "locations")))).toEqual(
      expect.arrayContaining(["file", "line"]),
    );
    const nestedEntity = item(property(nestedLogic, "entities"));
    expect(required(nestedEntity)).toEqual(expect.arrayContaining(["name", "locations"]));
    const stateMachine = item(property(sourceSchema, "stateMachines"));
    const state = item(property(stateMachine, "states"));
    expect(required(state)).toContain("name");

    const doneSchema = schema(registry.get("api_model_done")?.inputSchema);
    expect(property(doneSchema, "status").enum).toEqual(["done", "failed"]);
  });

  it("writes API mappings and five logic sections to SQLite and reads each section through the tool", async () => {
    const harness = await createHarness();
    const apiResult = await harness.execute("api_model_submit", {
      openapi: openApiDocument(),
      info: { description: "Order endpoints" },
      servers: [{ url: "/v1" }],
      entities: [
        {
          name: "Order",
          description: "A customer order",
          fields: [{ name: "id", type: "string", description: "Order identifier" }],
          relations: [],
        },
      ],
    });
    const apiOutput = expectJsonStringSuccess(apiResult);
    const apiRecord = apiOutput.record as { id: string };
    expect(apiRecord.id).toBeTypeOf("string");

    const sourceResult = await harness.execute("source_model_submit", {
      apis: [
        { ...apiSourceMapping("GET", "/orders"), method: "get" },
        apiSourceMapping("POST", "/orders"),
      ],
      entities: [
        {
          name: "Order",
          table: "orders",
          fields: [{ name: "id", meaning: "Order identifier" }],
          locations: [location()],
        },
      ],
      relations: [{ from: "Order", to: "Order", kind: "contains", locations: [location()] }],
      stateMachines: [
        {
          subject: "Order",
          initial: "pending",
          states: [{ name: "pending" }, { name: "paid" }],
          transitions: [
            {
              from: "pending",
              to: "paid",
              trigger: "POST /orders",
              locations: [location()],
            },
          ],
          locations: [location()],
        },
      ],
      rules: [
        {
          id: "order.readable",
          kind: "precondition",
          subject: "Order",
          statement: "The caller can access the order.",
          apis: ["GET /orders"],
          locations: [location()],
        },
      ],
      apiDependencies: [
        {
          from: "POST /orders",
          to: "GET /orders",
          kind: "requires",
          description: "Create then read the order.",
          locations: [location()],
        },
      ],
    });
    expectJsonStringSuccess(sourceResult);

    const storedRecord = harness.store.getRecord(WORKSPACE_KEY, apiRecord.id);
    expect(storedRecord?.openapi.info).toMatchObject({ description: "Order endpoints" });
    expect(storedRecord?.openapi.servers).toEqual([{ url: "/v1" }]);
    expect(storedRecord?.apis.map(({ method }) => method)).toEqual(["GET", "POST"]);
    for (const section of LOGIC_SECTIONS) {
      expect(storedRecord?.logic[section]).toHaveLength(1);
    }

    const apiRead = await harness.execute("api_model_read", {
      id: apiRecord.id,
      part: "apis",
    });
    const apiReadOutput = expectJsonStringSuccess(apiRead);
    expect(JSON.stringify(apiReadOutput)).toContain("/orders");
    expect(JSON.stringify(apiReadOutput)).toContain("listOrders");

    for (const section of LOGIC_SECTIONS) {
      const readResult = await harness.execute("api_model_read", {
        id: apiRecord.id,
        part: "logic",
        section,
      });
      const readOutput = expectJsonStringSuccess(readResult);
      expect(readOutput.section).toBe(section);
      expect(readOutput.total).toBe(1);
      expect(readOutput.items).toEqual(storedRecord?.logic[section]);
    }

    const doneResult = await harness.execute("api_model_done", {
      status: "done",
      note: "Model complete",
    });
    const doneOutput = expectJsonStringSuccess(doneResult);
    expect((doneOutput.record as { status: string }).status).toBe("done");
  });

  it("returns readable execution failures for empty, incomplete, and out-of-workspace source submissions", async () => {
    const harness = await createHarness();

    const empty = await harness.execute("source_model_submit", {});
    expectBusinessFailure(empty, /源码映射|业务逻辑/u);

    const missingNestedField = await harness.execute("source_model_submit", {
      apis: [
        {
          method: "GET",
          path: "/orders",
          handler: { name: "listOrders" },
          callChain: [],
          dataAccess: [],
          authChecks: [],
          externalCalls: [],
        },
      ],
    });
    expectBusinessFailure(missingNestedField, /apis\[0\].handler.location|location/u);
    expect(missingNestedField.modelContent).toMatch(/缺少必填字段|file|line/u);

    const outOfWorkspacePath = await harness.execute("source_model_submit", {
      apis: [
        {
          ...apiSourceMapping("GET", "/orders"),
          handler: { name: "listOrders", location: location("../../outside.ts") },
        },
      ],
    });
    expectBusinessFailure(outOfWorkspacePath, /handler.location.file|工作区/u);
  });

  it("returns API, read, and completion business errors through the executor error envelope", async () => {
    const harness = await createHarness();

    const apiFailure = await harness.execute("api_model_submit", { entities: [] });
    expectBusinessFailure(apiFailure, /首次提交|业务实体/u);

    const readFailure = await harness.execute("api_model_read", {
      id: "missing-model-id",
      part: "overview",
    });
    expectBusinessFailure(readFailure, /找不到/u);

    const doneFailure = await harness.execute("api_model_done", {});
    expectBusinessFailure(doneFailure, /请先提交/u);
  });
});
