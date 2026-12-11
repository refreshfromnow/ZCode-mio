import { describe, expect, it, vi } from "vitest";
import {
  buildModelingBrief,
  danglingReferences,
  emptyLogic,
  exportBusinessModel,
  mergeLogic,
  mergeOpenApiDraft,
  normalizeLocation,
  pagePathItems,
  sameBusinessTarget,
  validateOpenApiDocument,
} from "@zcode/shared/business-modeling";
import type {
  ApiSourceMapping,
  BusinessLogicModel,
  BusinessModelRecord,
} from "@zcode/shared/business-modeling";

function openApiDocument(paths: Record<string, unknown> = { "/items": {} }): {
  openapi: string;
  info: Record<string, unknown>;
  paths: Record<string, unknown>;
} {
  return {
    openapi: "3.1.0",
    info: { title: "Catalog", version: "1.0.0" },
    paths,
  };
}

function location(file = "src/orders.ts", line = 12) {
  return { file, line };
}

function makeRecord(overrides: Partial<BusinessModelRecord> = {}): BusinessModelRecord {
  const logic = emptyLogic();
  return {
    id: "model-12345678-90ab-cdef",
    workspaceKey: "workspace-shop",
    sessionId: "session-current",
    sessionTitle: "Model shop",
    title: "Shop API",
    target: "https://shop.example.test",
    source: "src",
    status: "modeling",
    pathCount: 1,
    operationCount: 1,
    entityCount: 0,
    apiCount: 0,
    stateMachineCount: 0,
    ruleCount: 0,
    submissions: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    doneAt: null,
    openapi: openApiDocument(),
    entities: [],
    apis: [],
    logic,
    ...overrides,
  };
}

function apiMapping(method: string, path: string): ApiSourceMapping {
  return {
    method,
    path,
    handler: { name: "orders", location: location() },
    callChain: [],
    dataAccess: [],
    authChecks: [],
    externalCalls: [],
  };
}

describe("business-modeling OpenAPI helpers", () => {
  it("accepts a legal OpenAPI 3 document and rejects invalid required structure", () => {
    expect(validateOpenApiDocument(openApiDocument())).toEqual([]);

    const invalid = validateOpenApiDocument({
      openapi: "2.0",
      info: { title: "", version: " " },
      paths: [],
    });
    expect(invalid.length).toBeGreaterThan(0);
  });

  it("enforces the path count and measures serialized OpenAPI size in UTF-8 bytes", () => {
    const atLimit = Object.fromEntries(
      Array.from({ length: 5_000 }, (_, index) => ["/resource/" + index, {}]),
    );
    expect(validateOpenApiDocument(openApiDocument(atLimit))).toEqual([]);

    const overLimit = { ...atLimit, "/resource/5000": {} };
    expect(validateOpenApiDocument(openApiDocument(overLimit))).toContain(
      "paths 超过 5000 条路径。",
    );

    const underByteLimit = openApiDocument();
    underByteLimit.info.description = "界".repeat(170_000);
    expect(validateOpenApiDocument(underByteLimit)).toEqual([]);

    const overByteLimit = openApiDocument();
    overByteLimit.info.description = "界".repeat(175_000);
    expect(validateOpenApiDocument(overByteLimit)).toContain("OpenAPI 文档超过 512 KB。");
  });

  it("merges partial paths and component entries while preserving untouched entries", () => {
    const base = {
      ...openApiDocument({
        "/items": { get: { summary: "Old list operation" } },
        "/health": { get: { summary: "Health" } },
      }),
      components: {
        schemas: {
          Item: { type: "object", description: "old" },
          Retained: { type: "string" },
        },
        securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      },
    };
    const patch = {
      paths: { "/items": { post: { summary: "Create item" } } },
      components: {
        schemas: {
          Item: { type: "object", description: "updated" },
          Added: { type: "integer" },
        },
      },
    };

    const merged = mergeOpenApiDraft(base, patch);
    expect(merged.paths).toEqual({
      "/items": { post: { summary: "Create item" } },
      "/health": { get: { summary: "Health" } },
    });
    expect(merged.components).toEqual({
      schemas: {
        Item: { type: "object", description: "updated" },
        Retained: { type: "string" },
        Added: { type: "integer" },
      },
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    });
  });

  it("filters path pages and resolves escaped local JSON Pointers", () => {
    const doc = {
      ...openApiDocument({
        "/health": { get: { summary: "Health" } },
        "/orders": {
          get: {
            summary: "List orders",
            responses: {
              "200": {
                description: "Orders",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Order~1State~0Value" },
                  },
                },
              },
            },
          },
        },
      }),
      components: {
        schemas: {
          "Order/State~Value": {
            type: "object",
            properties: { state: { type: "string" } },
          },
        },
      },
    };

    const page = pagePathItems(doc, { search: "/orders", page: 1, pageSize: 10 });
    expect(page.total).toBe(1);
    const item = page.items[0]?.item as {
      get: { responses: { "200": { content: { "application/json": { schema: unknown } } } } };
    };
    expect(item.get.responses["200"].content["application/json"].schema).toEqual({
      type: "object",
      properties: { state: { type: "string" } },
    });
  });

  it("keeps cyclic local references finite and applies page and search parameters", () => {
    const doc = {
      ...openApiDocument({
        "/node": {
          get: {
            summary: "Read node",
            responses: {
              "200": {
                description: "Node",
                content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } },
              },
            },
          },
        },
        "/other": { get: { summary: "Other" } },
      }),
      components: {
        schemas: {
          Node: {
            type: "object",
            properties: { next: { $ref: "#/components/schemas/Node" } },
          },
        },
      },
    };

    const page = pagePathItems(doc, { search: "/node", page: 1, pageSize: 1 });
    expect(page.total).toBe(1);
    expect(page.items[0]?.path).toBe("/node");
    expect(() => JSON.stringify(page)).not.toThrow();
    expect(JSON.stringify(page)).toContain('"type":"object"');

    const secondPage = pagePathItems(
      { paths: { "/a": {}, "/b": {}, "/c": {} } },
      { page: 2, pageSize: 1 },
    );
    expect(secondPage.total).toBe(3);
    expect(secondPage.items.map((entry) => entry.path)).toEqual(["/b"]);
  });
});

describe("business-modeling source helpers", () => {
  it("normalizes Windows and POSIX relative and absolute file paths inside the workspace", () => {
    const windowsProblems: string[] = [];
    expect(
      normalizeLocation(
        { file: "src\\handlers\\order.ts", line: 8, endLine: 12 },
        "handler",
        "C:\\workspace\\shop",
        windowsProblems,
      ),
    ).toEqual({ file: "src/handlers/order.ts", line: 8, endLine: 12 });
    expect(
      normalizeLocation(
        { file: "C:\\workspace\\shop\\src\\orders.ts", line: 3 },
        "handler",
        "C:\\workspace\\shop",
        windowsProblems,
      ),
    ).toEqual({ file: "src/orders.ts", line: 3 });

    const posixProblems: string[] = [];
    expect(
      normalizeLocation(
        { file: "src/orders.ts", line: 4 },
        "handler",
        "/workspace/shop",
        posixProblems,
      ),
    ).toEqual({ file: "src/orders.ts", line: 4 });
    expect(
      normalizeLocation(
        { file: "/workspace/shop/src/orders.ts", line: 5 },
        "handler",
        "/workspace/shop",
        posixProblems,
      ),
    ).toEqual({ file: "src/orders.ts", line: 5 });
    expect(windowsProblems).toEqual([]);
    expect(posixProblems).toEqual([]);
  });

  it("rejects relative and absolute paths that escape the workspace", () => {
    const problems: string[] = [];
    expect(
      normalizeLocation(
        { file: "..\\..\\private\\secrets.ts", line: 1 },
        "handler",
        "C:\\workspace\\shop",
        problems,
      ),
    ).toBeUndefined();
    expect(problems.length).toBeGreaterThan(0);

    const absoluteProblems: string[] = [];
    expect(
      normalizeLocation(
        { file: "D:\\outside\\secret.ts", line: 1 },
        "handler",
        "C:\\workspace\\shop",
        absoluteProblems,
      ),
    ).toBeUndefined();
    expect(absoluteProblems.length).toBeGreaterThan(0);
  });

  it("merges each of the five logic lists by its stable identity key", () => {
    const locations = [location()];
    const base: BusinessLogicModel = {
      entities: [{ name: "Order", description: "old", locations }],
      relations: [{ from: "Order", to: "Customer", kind: "owns", description: "old", locations }],
      stateMachines: [
        {
          subject: "Order",
          states: [{ name: "pending" }],
          transitions: [],
          locations,
        },
      ],
      rules: [
        {
          id: "order.pay.precondition",
          kind: "precondition",
          subject: "Order",
          statement: "old",
          locations,
        },
      ],
      apiDependencies: [
        {
          from: "POST /orders",
          to: "GET /orders",
          kind: "requires",
          description: "old",
          locations,
        },
      ],
    };
    const patch: Partial<BusinessLogicModel> = {
      entities: [{ name: "Order", description: "new", locations }],
      relations: [{ from: "Order", to: "Customer", kind: "owns", description: "new", locations }],
      stateMachines: [
        {
          subject: "Order",
          description: "new",
          states: [{ name: "pending" }],
          transitions: [],
          locations,
        },
      ],
      rules: [
        {
          id: "order.pay.precondition",
          kind: "precondition",
          subject: "Order",
          statement: "new",
          locations,
        },
      ],
      apiDependencies: [
        {
          from: "POST /orders",
          to: "GET /orders",
          kind: "requires",
          description: "new",
          locations,
        },
      ],
    };

    const merged = mergeLogic(base, patch);
    expect(merged.entities).toHaveLength(1);
    expect(merged.entities[0]?.description).toBe("new");
    expect(merged.relations).toHaveLength(1);
    expect(merged.relations[0]?.description).toBe("new");
    expect(merged.stateMachines).toHaveLength(1);
    expect(merged.stateMachines[0]?.description).toBe("new");
    expect(merged.rules).toHaveLength(1);
    expect(merged.rules[0]?.statement).toBe("new");
    expect(merged.apiDependencies).toHaveLength(1);
    expect(merged.apiDependencies[0]?.description).toBe("new");
  });

  it("reports dangling entity and API references while accepting case-normalized mapped APIs", () => {
    const locations = [location()];
    const logic: BusinessLogicModel = {
      entities: [{ name: "Order", locations }],
      relations: [{ from: "Order", to: "MissingCustomer", kind: "owns", locations }],
      stateMachines: [
        {
          subject: "Order",
          states: [{ name: "pending" }, { name: "paid" }],
          transitions: [
            {
              from: "pending",
              to: "paid",
              trigger: "DELETE /orders/{id}",
              locations,
            },
          ],
          locations,
        },
      ],
      rules: [
        {
          id: "order.read",
          kind: "precondition",
          subject: "Order",
          statement: "Must be readable",
          apis: ["post /orders"],
          locations,
        },
      ],
      apiDependencies: [
        {
          from: "POST /orders",
          to: "GET /orders/{id}",
          kind: "requires",
          locations,
        },
      ],
    };

    const warnings = danglingReferences([apiMapping("POST", "/orders")], logic);
    expect(warnings.join("\n")).toContain("MissingCustomer");
    expect(warnings.join("\n")).toContain("DELETE /orders/{id}");
    expect(warnings.join("\n")).toContain("GET /orders/{id}");
    expect(warnings.join("\n")).not.toContain("post /orders");
  });
});

describe("business-modeling target scope", () => {
  it.each([
    ["https://EXAMPLE.com/", "example.com", true],
    ["http://example.com/v1", "example.com/v1/", true],
    ["https://example.com/v1/", "https://EXAMPLE.com/v1", true],
    ["https://example.com/v1", "http://example.com/v1", false],
    ["https://example.com/v1", "example.com/v2", false],
    ["https://example.com:8443/v1", "example.com/v1", false],
  ])("compares %s and %s in both directions", (left, right, matches) => {
    expect(sameBusinessTarget(left, right)).toBe(matches);
    expect(sameBusinessTarget(right, left)).toBe(matches);
  });
});

describe("business-modeling exports and briefing", () => {
  it("exports JSON, YAML, record JSON, and Markdown with the injected YAML serializer", () => {
    const record = makeRecord();
    const stringifyYaml = vi.fn((_value: unknown) => "serialized yaml");
    const options = { stringifyYaml };

    const json = exportBusinessModel(record, "json", options);
    const yaml = exportBusinessModel(record, "yaml", options);
    const wholeRecord = exportBusinessModel(record, "record", options);
    const markdown = exportBusinessModel(record, "markdown", options);

    expect(json.filename.endsWith(".json")).toBe(true);
    expect(JSON.parse(json.content)).toBeDefined();
    expect(yaml.filename.endsWith(".yaml")).toBe(true);
    expect(yaml.content).toBe("serialized yaml");
    expect(stringifyYaml).toHaveBeenCalledTimes(1);
    expect(wholeRecord.filename.endsWith(".json")).toBe(true);
    expect(() => JSON.parse(wholeRecord.content)).not.toThrow();
    expect(markdown.filename.endsWith(".md")).toBe(true);
    expect(markdown.content).toContain(record.title);
  });

  it("lists only the current session and matching target records in the briefing", () => {
    const currentSession = makeRecord({
      id: "model-current-session",
      sessionId: "session-current",
      title: "Current session record",
      target: "https://different.example.test",
    });
    const matchingTarget = makeRecord({
      id: "model-matching-target",
      sessionId: "session-other",
      title: "Matching target record",
    });
    const unrelated = makeRecord({
      id: "model-unrelated",
      sessionId: "session-other",
      title: "Unrelated target record",
      target: "https://unrelated.example.test",
    });

    const brief = buildModelingBrief({
      workspaceName: "Shop workspace",
      currentSessionId: "session-current",
      currentTarget: "shop.example.test",
      matchingRecords: [currentSession, matchingTarget, unrelated],
      otherWorkspaceRecordCount: 2,
    });

    expect(brief).toContain("Shop workspace");
    expect(brief).toContain("Current session record");
    expect(brief).toContain("Matching target record");
    expect(brief).not.toContain("Unrelated target record");
    expect(brief).toContain("2");
  });

  it("instructs the model to report missing authorization checks and submit source mappings in batches", () => {
    const brief = buildModelingBrief({
      workspaceName: "Shop workspace",
      currentSessionId: "session-current",
      matchingRecords: [],
      otherWorkspaceRecordCount: 0,
    });

    expect(brief).toMatch(/身份、权限或资源归属校验.*authChecks.*\[\].*notes.*高危审计线索.*严禁编造/);
    expect(brief).toMatch(/source_model_submit.*按模块.*10–20 个接口.*边读边提交.*截断/);
  });
});
