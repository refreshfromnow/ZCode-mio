import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ApiSourceMapping } from "@zcode/shared/business-modeling";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import { getBusinessModelTargets } from "../businessModelTargets.js";
import { formatBusinessModelingProgress } from "../capsuleProgress.js";
import businessModelingZhCN from "../locales/zh-CN.js";
import {
  expandOpenApiRefs,
  filterOpenApiOperations,
  getOpenApiOverview,
  getOpenApiOperations,
} from "../openApiPresentation.js";
import { filterSourceMappings } from "../sourceMappingFilters.js";
import { commonCodeLocationRoot, formatModelCodeLocation } from "../codeLocationPresentation.js";

const chineseMessages: Record<string, string> = businessModelingZhCN;

const formatChineseMessage: IntlInstance["formatMessage"] = ({ id }, values = {}) => {
  const message = chineseMessages[id];
  assert.ok(message, `Missing Chinese message: ${id}`);
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, String(value)),
    message,
  );
};

function mapping(overrides: Partial<ApiSourceMapping> = {}): ApiSourceMapping {
  return {
    method: "GET",
    path: "/orders",
    module: "orders",
    summary: "List orders",
    handler: { name: "listOrders", location: { file: "src/orders/controller.ts", line: 10 } },
    callChain: [],
    dataAccess: [],
    authChecks: [],
    externalCalls: [],
    ...overrides,
  };
}

describe("OpenAPI presentation helpers", () => {
  it("reads overview text and server URLs without transforming them", () => {
    const overview = getOpenApiOverview({
      info: {
        title: "Inventory API",
        version: "2.5.0",
        description: "First line\nSecond line with <em>literal HTML</em>.",
      },
      servers: [
        {
          url: "https://{region}.example.test:{port}/{basePath}",
          description: "Regional endpoint",
        },
        { url: "/v1/{tenant}", description: "Relative endpoint" },
      ],
    });

    assert.equal(overview.title, "Inventory API");
    assert.equal(overview.version, "2.5.0");
    assert.equal(overview.description, "First line\nSecond line with <em>literal HTML</em>.");
    assert.deepEqual(
      overview.servers.map(({ url }) => url),
      ["https://{region}.example.test:{port}/{basePath}", "/v1/{tenant}"],
    );
    assert.equal(overview.servers[0]?.description, "Regional endpoint");
    assert.equal(overview.servers[1]?.description, "Relative endpoint");
  });

  it("ignores non-string and blank overview fields and server URLs", () => {
    const overview = getOpenApiOverview({
      info: { title: 12, version: " \t", description: ["unavailable"] },
      servers: [
        { url: "  ", description: "Blank URL" },
        { url: 9, description: "Non-string URL" },
        { url: "https://example.test:invalid" },
        { url: "/a path with spaces" },
        { url: "/health", description: false },
        { url: "/metrics", description: " \t" },
      ],
    });

    assert.equal(overview.title, undefined);
    assert.equal(overview.version, undefined);
    assert.equal(overview.description, undefined);
    assert.deepEqual(
      overview.servers.map(({ url }) => url),
      ["/health", "/metrics"],
    );
    assert.equal(overview.servers[0]?.description, undefined);
    assert.equal(overview.servers[1]?.description, undefined);
  });

  it("handles malformed overview and server shapes", () => {
    const overview = getOpenApiOverview({
      info: [],
      servers: [null, "https://example.test", [], {}, { url: " \t" }],
    });

    assert.equal(overview.title, undefined);
    assert.equal(overview.version, undefined);
    assert.equal(overview.description, undefined);
    assert.deepEqual(overview.servers, []);
  });

  it("returns an empty overview for an empty document", () => {
    const overview = getOpenApiOverview({});

    assert.equal(overview.title, undefined);
    assert.equal(overview.version, undefined);
    assert.equal(overview.description, undefined);
    assert.deepEqual(overview.servers, []);
  });

  it("collects declared operations with normalized methods and source metadata", () => {
    const operations = getOpenApiOperations({
      paths: {
        "/orders": {
          get: {
            operationId: "listOrders",
            tags: ["orders", 7],
            summary: "List orders",
            description: "来自源码：订单列表处理器",
          },
          post: {
            operationId: "createOrder",
            tags: ["orders"],
            summary: "Create an order",
            description: "Creates an order from the supplied details.",
          },
        },
        "/users/{id}": {
          get: {
            operationId: "getUser",
            tags: ["accounts"],
            summary: "Get user profile",
          },
        },
      },
    });

    assert.deepEqual(
      operations.map(({ method, path, tags, summary, fromSource }) => ({
        method,
        path,
        tags,
        summary,
        fromSource,
      })),
      [
        {
          method: "GET",
          path: "/orders",
          tags: ["orders"],
          summary: "List orders",
          fromSource: true,
        },
        {
          method: "POST",
          path: "/orders",
          tags: ["orders"],
          summary: "Create an order",
          fromSource: false,
        },
        {
          method: "GET",
          path: "/users/{id}",
          tags: ["accounts"],
          summary: "Get user profile",
          fromSource: false,
        },
      ],
    );
    assert.equal(operations[0]?.description, "来自源码：订单列表处理器");
  });

  it("filters operations by text, path, and tag", () => {
    const operations = getOpenApiOperations({
      paths: {
        "/orders": {
          get: { operationId: "listOrders", tags: ["orders"], summary: "List orders" },
          post: { operationId: "createOrder", tags: ["orders"], summary: "Create order" },
        },
        "/users/{id}": {
          get: { operationId: "getUser", tags: ["accounts"], summary: "Get user profile" },
        },
      },
    });

    assert.deepEqual(
      filterOpenApiOperations(operations, { path: "/orders", tag: "orders" }).map(
        ({ method }) => method,
      ),
      ["GET", "POST"],
    );
    assert.deepEqual(
      filterOpenApiOperations(operations, { search: "  USER PROFILE " }).map(
        ({ path, method }) => `${method} ${path}`,
      ),
      ["GET /users/{id}"],
    );
  });

  it("expands local references, keeps recursive and external references, and respects depth", () => {
    const document = {
      components: {
        schemas: {
          Node: {
            type: "object",
            properties: {
              label: { type: "string" },
              next: { $ref: "#/components/schemas/Node" },
            },
          },
        },
      },
    };

    assert.deepEqual(
      expandOpenApiRefs(document, {
        $ref: "#/components/schemas/Node",
        description: "A linked node",
      }),
      {
        type: "object",
        properties: {
          label: { type: "string" },
          next: { $ref: "#/components/schemas/Node" },
        },
        description: "A linked node",
      },
    );
    assert.deepEqual(expandOpenApiRefs(document, { $ref: "https://example.test/schema.json" }), {
      $ref: "https://example.test/schema.json",
    });
    assert.deepEqual(expandOpenApiRefs(document, { $ref: "#/components/schemas/Node" }, 0), {
      $ref: "#/components/schemas/Node",
    });
  });
});

describe("source mapping filters", () => {
  const mappings = [
    mapping({
      path: "/orders/private",
      summary: "Read private orders",
      authChecks: [
        {
          kind: "authentication",
          note: "Requires a signed-in user",
          location: { file: "src/orders/auth.ts", line: 4 },
        },
      ],
    }),
    mapping({
      path: "/orders/public",
      summary: "Read public catalog",
      handler: { name: "listCatalog", location: { file: "src/catalog/handler.ts", line: 20 } },
      externalCalls: [
        {
          kind: "cache",
          target: "redis catalog cache",
          location: { file: "src/catalog/cache.ts", line: 8 },
        },
      ],
    }),
    mapping({
      path: "/billing/invoices",
      module: "billing",
      summary: "List invoices",
    }),
  ];

  it("combines module, missing authorization, and text filters", () => {
    assert.deepEqual(
      filterSourceMappings(mappings, {
        module: "orders",
        missingAuthOnly: true,
        search: " PUBLIC CATALOG ",
      }).map(({ path }) => path),
      ["/orders/public"],
    );
  });

  it("searches handler and external-call details case-insensitively", () => {
    assert.deepEqual(
      filterSourceMappings(mappings, { search: " REDIS " }).map(({ path }) => path),
      ["/orders/public"],
    );
    assert.deepEqual(
      filterSourceMappings(mappings, { module: "billing" }).map(({ path }) => path),
      ["/billing/invoices"],
    );
  });
});

describe("code location presentation", () => {
  it("finds a shared directory root using complete path segments", () => {
    assert.equal(
      commonCodeLocationRoot([
        "C:\\repo\\src\\modules\\orders\\handler.ts",
        "C:\\repo\\src\\modules\\orders\\repository.ts",
      ]),
      "C:/repo/src/modules/orders",
    );
    assert.equal(
      commonCodeLocationRoot(["src/modules/orders/handler.ts", "src/modules/billing/handler.ts"]),
      "src/modules",
    );
    assert.equal(commonCodeLocationRoot([]), "");
  });

  it("formats relative file paths and optional line ranges", () => {
    const root = "C:/repo/src/modules/orders";
    assert.equal(
      formatModelCodeLocation(
        { file: "C:\\repo\\src\\modules\\orders\\handler.ts", line: 18, endLine: 22 },
        root,
      ),
      "handler.ts:18-22",
    );
    assert.equal(
      formatModelCodeLocation(
        { file: "C:/repo/src/modules/orders/handler.ts", line: 18, endLine: 18 },
        root,
      ),
      "handler.ts:18",
    );
    assert.equal(
      formatModelCodeLocation({ file: "outside/file.ts", line: 3 }, root),
      "outside/file.ts:3",
    );
  });
});

describe("business modeling capsule progress", () => {
  it("shows the active state without counts and omits inactive or missing states", () => {
    assert.equal(
      formatBusinessModelingProgress(
        { active: true, pathCount: 0, operationCount: 0, apiCount: 0 },
        formatChineseMessage,
      ),
      "建模中",
    );
    assert.equal(
      formatBusinessModelingProgress(
        { active: false, pathCount: 12, operationCount: 12, apiCount: 8 },
        formatChineseMessage,
      ),
      undefined,
    );
    assert.equal(formatBusinessModelingProgress(null, formatChineseMessage), undefined);
    assert.equal(formatBusinessModelingProgress(undefined, formatChineseMessage), undefined);
  });

  it("formats paths, operation fallback, mappings, and both independent counts", () => {
    assert.equal(
      formatBusinessModelingProgress(
        { active: true, pathCount: 12, operationCount: 0, apiCount: 0 },
        formatChineseMessage,
      ),
      "建模中 · 12 条路径",
    );
    assert.equal(
      formatBusinessModelingProgress(
        { active: true, pathCount: 0, operationCount: 12, apiCount: 0 },
        formatChineseMessage,
      ),
      "建模中 · 12 项操作",
    );
    assert.equal(
      formatBusinessModelingProgress(
        { active: true, pathCount: 0, operationCount: 0, apiCount: 8 },
        formatChineseMessage,
      ),
      "建模中 · 8 个映射",
    );
    assert.equal(
      formatBusinessModelingProgress(
        { active: true, pathCount: 12, operationCount: 20, apiCount: 8 },
        formatChineseMessage,
      ),
      "建模中 · 12 条路径 · 8 个映射",
    );
  });
});

describe("business model targets", () => {
  it("merges a bare host with its explicit HTTPS target and keeps subdomains", () => {
    assert.deepEqual(
      getBusinessModelTargets([
        { target: "shop.example.com" },
        { target: "https://shop.example.com" },
        { target: "api.shop.example.com" },
      ]),
      ["api.shop.example.com", "https://shop.example.com"],
    );
  });

  it("keeps explicit HTTP and HTTPS targets distinct when a bare host is present", () => {
    assert.deepEqual(
      getBusinessModelTargets([
        { target: "shop.example.com" },
        { target: "https://shop.example.com" },
        { target: "http://shop.example.com" },
      ]),
      ["http://shop.example.com", "https://shop.example.com"],
    );
  });
});
