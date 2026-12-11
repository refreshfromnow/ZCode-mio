import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ApiModelSubmitInput,
  BusinessModelRecord,
  ModelingSubmitOutcome,
  SourceModelSubmitInput,
} from "@zcode/shared/business-modeling";
import type { BusinessModelOrigin } from "../../src/runtime/business-modeling/contract.js";
import { BusinessModelStore } from "../../src/runtime/business-modeling/store.js";

const TEMP_DIRECTORY_PREFIX = "zcode-business-modeling-store-";
const SHOP_TARGET = "https://shop.example.test";
const WORKSPACE_KEY = "workspace-shop";

let testDirectory: string | undefined;
let stores: BusinessModelStore[] = [];

function removeTestDirectorySafely(directory: string): void {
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

function makeStore(): BusinessModelStore {
  if (!testDirectory) throw new Error("The test directory has not been created.");
  const store = new BusinessModelStore(join(testDirectory, "business-models.db"));
  stores.push(store);
  return store;
}

function makeOrigin(overrides: Partial<BusinessModelOrigin> = {}): BusinessModelOrigin {
  if (!testDirectory) throw new Error("The test directory has not been created.");
  return {
    workspaceKey: WORKSPACE_KEY,
    sessionId: "session-orders",
    sessionTitle: "Order service",
    workingDirectory: join(testDirectory, "workspace"),
    target: SHOP_TARGET,
    source: "src",
    ...overrides,
  };
}

function makeApiInput(overrides: Partial<ApiModelSubmitInput> = {}): ApiModelSubmitInput {
  return {
    title: "Orders API",
    target: SHOP_TARGET,
    source: "src",
    note: "initial API model",
    openapi: {
      openapi: "3.1.0",
      info: { title: "Orders API", version: "1.0.0" },
      paths: {
        "/orders": {
          get: { summary: "List orders" },
        },
      },
    },
    ...overrides,
  };
}

function successfulSubmission(outcome: ModelingSubmitOutcome): BusinessModelRecord {
  if (!outcome.ok) throw new Error(outcome.errors.join("; "));
  return outcome.record;
}

function submitApi(
  store: BusinessModelStore,
  originOverrides: Partial<BusinessModelOrigin> = {},
  inputOverrides: Partial<ApiModelSubmitInput> = {},
  runId: string | null = null,
): BusinessModelRecord {
  const origin = makeOrigin(originOverrides);
  const input = makeApiInput({ target: origin.target, ...inputOverrides });
  return successfulSubmission(store.submitApi(origin, runId, input));
}

function closeAsManual(store: BusinessModelStore, record: BusinessModelRecord): void {
  const result = store.end(record.workspaceKey, record.id);
  if (!result.ok) throw new Error(result.error);
  expect(result.changed).toBe(true);
}

function sourceEntity(name: string, description: string) {
  return {
    name,
    description,
    locations: [{ file: "src/models/order.ts", line: 4 }],
  };
}

function sourceApi(path: string, handlerName: string) {
  return {
    method: "GET",
    path,
    handler: { name: handlerName, location: { file: "src/routes/orders.ts", line: 12 } },
    callChain: [],
    dataAccess: [],
    authChecks: [],
    externalCalls: [],
  };
}

function sourceInput(overrides: Partial<SourceModelSubmitInput> = {}): SourceModelSubmitInput {
  return {
    source: "src",
    entities: [sourceEntity("Order", "Order record")],
    ...overrides,
  };
}

function makeApiPatch(overrides: Partial<ApiModelSubmitInput> = {}): ApiModelSubmitInput {
  return makeApiInput({ openapi: undefined, ...overrides });
}

function submitApiPatch(store: BusinessModelStore, patch: Partial<ApiModelSubmitInput>) {
  return successfulSubmission(
    store.submitApi(makeOrigin(), null, makeApiPatch(patch)),
  );
}

beforeEach(() => {
  testDirectory = mkdtempSync(join(tmpdir(), TEMP_DIRECTORY_PREFIX));
  stores = [];
});

afterEach(() => {
  for (const store of stores) store.close();
  stores = [];
  if (testDirectory) removeTestDirectorySafely(testDirectory);
  testDirectory = undefined;
});

describe("BusinessModelStore", () => {
  it("isolates workspaces for list, get, end, and delete", () => {
    const store = makeStore();
    const record = submitApi(store);

    expect(store.list("workspace-other")).toEqual([]);
    expect(store.get("workspace-other", record.id)).toBeUndefined();
    expect(store.getRecord("workspace-other", record.id)).toBeUndefined();
    expect(store.end("workspace-other", record.id)).toMatchObject({
      ok: false,
      error: expect.any(String),
    });
    expect(store.delete("workspace-other", record.id)).toMatchObject({
      ok: false,
      error: expect.any(String),
    });

    expect(store.get(WORKSPACE_KEY, record.id)?.record.id).toBe(record.id);
    expect(store.list(WORKSPACE_KEY).map(({ id }) => id)).toEqual([record.id]);
  });

  it("combines session, normalized target, status, and case-insensitive search filters", () => {
    const store = makeStore();
    const matching = submitApi(
      store,
      { sessionId: "session-match" },
      { title: "Invoice processing" },
    );
    closeAsManual(store, matching);

    const wrongTarget = submitApi(
      store,
      { sessionId: "session-match", target: "https://billing.example.test" },
      { title: "Invoice from another target" },
    );
    closeAsManual(store, wrongTarget);

    submitApi(
      store,
      { sessionId: "session-match", target: SHOP_TARGET },
      { title: "Invoice still modeling" },
    );

    const wrongSession = submitApi(
      store,
      { sessionId: "session-other" },
      { title: "Invoice from another session" },
    );
    closeAsManual(store, wrongSession);

    const results = store.list(WORKSPACE_KEY, {
      sessionId: "session-match",
      target: "https://SHOP.example.test/",
      status: "manual",
      search: " INVOICE ",
    });

    expect(results.map(({ id }) => id)).toEqual([matching.id]);
  });

  it("matches bare targets across protocols and preserves exact explicit protocol and path filters", () => {
    const store = makeStore();
    const bareTarget = "shop.example.test/v1";
    const https = submitApi(store, { sessionId: "https", target: `https://${bareTarget}` });
    const http = submitApi(store, { sessionId: "http", target: `http://${bareTarget}` });
    const bare = submitApi(store, { sessionId: "bare", target: bareTarget });
    submitApi(store, { sessionId: "other-path", target: SHOP_TARGET });

    const idsFor = (target: string) =>
      store.list(WORKSPACE_KEY, { target }).map(({ id }) => id);
    expect(idsFor("SHOP.example.test/v1/")).toEqual([bare.id, http.id, https.id]);
    expect(idsFor(https.target)).toEqual([bare.id, https.id]);
    expect(idsFor(http.target)).toEqual([bare.id, http.id]);
  });

  it.each([
    [SHOP_TARGET, "shop.example.test"],
    ["shop.example.test", SHOP_TARGET],
  ])("preserves the explicit URL when the session binds %s and submits %s", (bound, target) => {
    const store = makeStore();
    const record = submitApi(store, { target: bound }, { target });

    expect(record.target).toBe(SHOP_TARGET);
    expect(store.getRecord(WORKSPACE_KEY, record.id)?.target).toBe(SHOP_TARGET);
    expect(store.list(WORKSPACE_KEY, { target: "shop.example.test" })[0]?.id).toBe(record.id);
  });

  it("records created, submitted, incremental submission, and ended events in order", () => {
    const store = makeStore();
    const first = submitApi(store, {}, { note: "first submission" });
    const firstDetails = store.get(WORKSPACE_KEY, first.id);
    expect(firstDetails?.events.map(({ kind }) => kind)).toEqual(["created", "submitted"]);
    expect(firstDetails?.events[1]?.note).toBe("first submission");

    const second = successfulSubmission(
      store.submitApi(
        makeOrigin(),
        null,
        makeApiInput({
          openapi: undefined,
          paths: { "/items": { post: { summary: "Create item" } } },
          note: "second submission",
        }),
      ),
    );
    expect(second.id).toBe(first.id);
    expect(Object.keys(second.openapi.paths as Record<string, unknown>)).toEqual([
      "/orders",
      "/items",
    ]);

    const ended = store.end(WORKSPACE_KEY, first.id, {
      status: "done",
      note: "model complete",
    });
    expect(ended.ok).toBe(true);
    if (!ended.ok) throw new Error(ended.error);
    expect(ended.changed).toBe(true);
    expect(ended.record.status).toBe("done");

    const details = store.get(WORKSPACE_KEY, first.id);
    expect(details?.events.map(({ kind }) => kind)).toEqual([
      "created",
      "submitted",
      "submitted",
      "done",
    ]);
    expect(details?.events[3]?.note).toBe("model complete");
  });

  it("merges API entities by name, retains empty patches, and replaces only when requested", () => {
    const store = makeStore();
    const first = submitApiPatch(store, {
      entities: [
        { name: "Order", description: "Initial order" },
        { name: "Customer", description: "Initial customer" },
      ],
    });
    const second = submitApiPatch(store, {
      entities: [
        { name: "Order", description: "Updated order" },
        { name: "Invoice", description: "New invoice" },
      ],
    });

    expect(second.id).toBe(first.id);
    expect(second.entities.map(({ name }) => name)).toEqual(["Order", "Customer", "Invoice"]);
    expect(second.entities[0]?.description).toBe("Updated order");

    const emptyPatch = submitApiPatch(store, { entities: [] });
    expect(emptyPatch.entities).toEqual(second.entities);

    const replacement = submitApiPatch(store, {
      entities: [{ name: "Shipment", description: "Replacement entity" }],
      replaceEntities: true,
    });
    expect(replacement.entities.map(({ name }) => name)).toEqual(["Shipment"]);
    expect(replacement.entities[0]?.description).toBe("Replacement entity");

    const cleared = submitApiPatch(store, { entities: [], replaceEntities: true });
    expect(cleared.entities).toEqual([]);
    expect(cleared.entityCount).toBe(0);
  });

  it("rejects cumulative API entity count overflow without changing the record", () => {
    const countStore = makeStore();
    submitApiPatch(countStore, {
      entities: Array.from({ length: 120 }, (_, index) => ({ name: `Entity${index}` })),
    });
    const atLimit = submitApiPatch(countStore, {
      entities: Array.from({ length: 80 }, (_, index) => ({ name: `Entity${index + 120}` })),
    });
    expect(atLimit.entityCount).toBe(200);

    const countBeforeRejectedWrite = countStore.getRecord(WORKSPACE_KEY, atLimit.id);
    const tooMany = countStore.submitApi(
      makeOrigin(),
      null,
      makeApiPatch({ entities: [{ name: "Entity200" }] }),
    );
    expect(tooMany).toMatchObject({ ok: false, errors: [expect.stringContaining("200")] });
    expect(countStore.getRecord(WORKSPACE_KEY, atLimit.id)).toEqual(countBeforeRejectedWrite);
  });

  it("rejects cumulative API entity size overflow without changing the record", () => {
    const sizeStore = makeStore();
    const belowLimit = submitApiPatch(sizeStore, {
      entities: [{ name: "LargeA", description: "a".repeat(300 * 1024) }],
    });
    const sizeBeforeRejectedWrite = sizeStore.getRecord(WORKSPACE_KEY, belowLimit.id);
    const tooLarge = sizeStore.submitApi(
      makeOrigin(),
      null,
      makeApiPatch({ entities: [{ name: "LargeB", description: "b".repeat(220 * 1024) }] }),
    );
    expect(tooLarge).toMatchObject({ ok: false, errors: [expect.stringContaining("512 KB")] });
    expect(sizeStore.getRecord(WORKSPACE_KEY, belowLimit.id)).toEqual(sizeBeforeRejectedWrite);
  });

  it("merges a resubmitted OpenAPI document and replaces it only when requested", () => {
    const store = makeStore();
    const original = {
      openapi: "3.1.0",
      info: {
        title: "Original",
        version: "1.0.0",
        description: "Original description",
        termsOfService: "https://example.test/terms",
        contact: { name: "API team", email: "api@example.test" },
        license: { name: "Apache-2.0" },
      },
      servers: [{ url: "https://shop.example.test/v1" }],
      paths: {
        "/orders": { get: { summary: "List orders" } },
        "/customers": { get: { summary: "List customers" } },
      },
      components: {
        schemas: {
          Order: { type: "object" },
          Customer: { type: "object" },
        },
      },
    };
    const first = submitApiPatch(store, { openapi: original });
    const merged = submitApiPatch(store, {
      openapi: {
        openapi: "3.1.0",
        info: { title: "T", version: "2.0.0", description: "notes" },
        paths: {},
      },
    });

    expect(Object.keys(merged.openapi.paths as Record<string, unknown>)).toEqual([
      "/orders",
      "/customers",
    ]);
    expect(merged.openapi.components).toEqual(original.components);
    expect(merged.openapi.info).toEqual({
      ...original.info,
      title: "T",
      version: "2.0.0",
      description: "notes",
    });

    const replacementDocument = {
      openapi: "3.1.0",
      info: { title: "Replacement", version: "3.0.0" },
      paths: { "/replacement": { get: { summary: "Replacement path" } } },
    };
    const replaced = successfulSubmission(
      store.submitApi(
        makeOrigin(),
        null,
        makeApiPatch({ openapi: replacementDocument, replaceDocument: true }),
      ),
    );

    expect(replaced.id).toBe(first.id);
    expect(replaced.openapi).toEqual(replacementDocument);
  });

  it("applies standalone info and servers patches in order, including on the first submission", () => {
    const store = makeStore();
    const first = submitApiPatch(store, {
      info: { description: "API documentation" },
      servers: [{ url: "https://shop.example.test/v1" }],
    });
    expect(first.openapi.info).toMatchObject({ description: "API documentation" });
    expect(first.openapi.servers).toEqual([{ url: "https://shop.example.test/v1" }]);

    const infoOnly = submitApiPatch(store, {
      info: { contact: { name: "Orders team" } },
    });
    expect(infoOnly.openapi.info).toMatchObject({
      title: "Order service",
      version: "1.0.0",
      description: "API documentation",
      contact: { name: "Orders team" },
    });
    expect(infoOnly.openapi.servers).toEqual([{ url: "https://shop.example.test/v1" }]);

    const combined = submitApiPatch(store, {
      openapi: {
        openapi: "3.1.0",
        info: { title: "Document title", version: "2.0.0" },
        servers: [{ url: "https://document.example.test" }],
        paths: { "/from-document": { get: { summary: "Document path" } } },
      },
      info: { description: "Standalone info patch" },
      servers: [{ url: "https://patch.example.test" }],
      paths: { "/from-paths": { get: { summary: "Paths patch" } } },
    });

    expect(combined.openapi.info).toMatchObject({
      title: "Document title",
      version: "2.0.0",
      description: "Standalone info patch",
      contact: { name: "Orders team" },
    });
    expect(combined.openapi.servers).toEqual([{ url: "https://patch.example.test" }]);
    expect(Object.keys(combined.openapi.paths as Record<string, unknown>)).toEqual([
      "/from-document",
      "/from-paths",
    ]);

    const clearedServers = submitApiPatch(store, { servers: [] });
    expect(clearedServers.openapi.servers).toEqual([]);
    expect(clearedServers.openapi.info).toEqual(combined.openapi.info);
  });

  it("does not persist a draft or timeline event after an invalid first submission", () => {
    const store = makeStore();
    const origin = makeOrigin();
    const rejected = store.submitApi(origin, null, {});

    expect(rejected.ok).toBe(false);
    expect(store.list(WORKSPACE_KEY)).toEqual([]);

    const created = successfulSubmission(store.submitApi(origin, null, makeApiInput()));
    expect(created.submissions).toBe(1);
    expect(store.get(WORKSPACE_KEY, created.id)?.events.map(({ kind }) => kind)).toEqual([
      "created",
      "submitted",
    ]);
  });

  it("creates a source-only model and merges later source submissions", () => {
    const store = makeStore();
    const origin = makeOrigin();
    const first = successfulSubmission(
      store.submitSource(
        origin,
        null,
        sourceInput({ entities: [sourceEntity("Order", "Initial order")] }),
      ),
    );

    expect(first.apis).toEqual([]);
    expect(first.openapi.paths).toEqual({});
    expect(first.logic.entities).toEqual([
      expect.objectContaining({ name: "Order", description: "Initial order" }),
    ]);

    const second = successfulSubmission(
      store.submitSource(
        origin,
        null,
        sourceInput({
          entities: [
            sourceEntity("Order", "Updated order"),
            sourceEntity("Customer", "Customer record"),
          ],
          apis: [sourceApi("/orders", "listOrders")],
        }),
      ),
    );

    expect(second.id).toBe(first.id);
    expect(second.submissions).toBe(2);
    expect(second.apis.map(({ path }) => path)).toEqual(["/orders"]);
    expect(second.logic.entities).toEqual([
      expect.objectContaining({ name: "Order", description: "Updated order" }),
      expect.objectContaining({ name: "Customer", description: "Customer record" }),
    ]);
    expect(store.get(WORKSPACE_KEY, first.id)?.events.map(({ kind }) => kind)).toEqual([
      "created",
      "submitted",
      "submitted",
    ]);
  });

  it("ends active work manually by default and makes repeated end calls idempotent", () => {
    const store = makeStore();
    const record = submitApi(store);

    const ended = store.end(WORKSPACE_KEY, record.id, { note: "Stopped by user" });
    expect(ended.ok).toBe(true);
    if (!ended.ok) throw new Error(ended.error);
    expect(ended.changed).toBe(true);
    expect(ended.record.status).toBe("manual");
    expect(ended.record.doneAt).toEqual(expect.any(String));

    const repeated = store.end(WORKSPACE_KEY, record.id, { status: "failed" });
    expect(repeated).toMatchObject({ ok: true, changed: false, record: { status: "manual" } });
    expect(store.get(WORKSPACE_KEY, record.id)?.events.map(({ kind }) => kind)).toEqual([
      "created",
      "submitted",
      "manual",
    ]);
    expect(store.get(WORKSPACE_KEY, record.id)?.events[2]?.note).toBe("Stopped by user");
  });

  it("deletes a record and makes it unavailable to subsequent reads", () => {
    const store = makeStore();
    const record = submitApi(store);

    expect(store.delete(WORKSPACE_KEY, record.id)).toEqual({
      ok: true,
      deletedId: record.id,
    });
    expect(store.get(WORKSPACE_KEY, record.id)).toBeUndefined();
    expect(store.list(WORKSPACE_KEY)).toEqual([]);
    expect(store.delete(WORKSPACE_KEY, record.id)).toMatchObject({
      ok: false,
      error: expect.any(String),
    });
  });

  it("persists across reopen and rejects API and source writes to ended runs", () => {
    const firstStore = makeStore();
    const record = submitApi(firstStore);
    firstStore.close();

    const reopenedStore = makeStore();
    expect(reopenedStore.get(WORKSPACE_KEY, record.id)?.record).toMatchObject({
      id: record.id,
      status: "modeling",
      submissions: 1,
    });
    expect(reopenedStore.get(WORKSPACE_KEY, record.id)?.events.map(({ kind }) => kind)).toEqual([
      "created",
      "submitted",
    ]);

    const ended = reopenedStore.end(WORKSPACE_KEY, record.id, { status: "done" });
    expect(ended.ok).toBe(true);
    const apiWrite = reopenedStore.submitApi(
      makeOrigin(),
      record.id,
      makeApiInput({
        openapi: undefined,
        paths: { "/late-api": { get: { summary: "Late write" } } },
      }),
    );
    const sourceWrite = reopenedStore.submitSource(
      makeOrigin(),
      record.id,
      sourceInput({ entities: [sourceEntity("LateEntity", "Late write")] }),
    );

    expect(apiWrite).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("已结束")],
    });
    expect(sourceWrite).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("已结束")],
    });
    expect(reopenedStore.get(WORKSPACE_KEY, record.id)?.record).toMatchObject({
      id: record.id,
      status: "done",
      submissions: 1,
    });
    expect(reopenedStore.get(WORKSPACE_KEY, record.id)?.events.map(({ kind }) => kind)).toEqual([
      "created",
      "submitted",
      "done",
    ]);
  });

  it("refuses submissions that change the bound target", () => {
    const store = makeStore();
    const record = submitApi(store);
    const rejected = store.submitApi(
      makeOrigin(),
      null,
      makeApiInput({
        openapi: undefined,
        paths: { "/payments": { get: { summary: "Wrong site" } } },
        target: "https://other.example.test",
        note: "must not persist",
      }),
    );

    expect(rejected).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("目标站点")],
    });
    expect(store.get(WORKSPACE_KEY, record.id)?.record).toMatchObject({
      target: SHOP_TARGET,
      submissions: 1,
    });
    expect(store.get(WORKSPACE_KEY, record.id)?.events.map(({ kind }) => kind)).toEqual([
      "created",
      "submitted",
    ]);
  });
});
