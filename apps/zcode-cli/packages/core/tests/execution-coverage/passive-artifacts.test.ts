import { describe, expect, it } from "vitest";
import {
  analyzeExecutionCoverage,
  type CoverageToolCall,
  type ExecutionCoverage,
} from "@zcode/shared/execution-coverage";

const TARGET = "https://api.example.test";

function toolCall(
  toolCallId: string,
  toolName: string,
  input: Record<string, unknown>,
  output: unknown,
  status: CoverageToolCall["status"] = "completed",
): CoverageToolCall {
  return { toolCallId, toolName, input, output, status };
}

function localArtifact(report: ExecutionCoverage, path: string) {
  const artifact = report.localArtifacts?.find((item) => item.path === path);
  if (!artifact) throw new Error(`Expected local artifact ${path}`);
  return artifact;
}

describe("passive execution artifacts", () => {
  it("extracts routes, annotations, parameters, and configuration names from offline files", () => {
    const decompiledPath = "C:/analysis/jadx/sources/com/example/ApiClient.java";
    const chunkPath = "C:/analysis/build/chunks/catalog.8f12.js";
    const scriptPath = "C:/analysis/build/assets/client.js";
    const apiDocPath = "C:/analysis/spec/openapi.json";
    const report = analyzeExecutionCoverage({
      request: "Review the JADX output for this app's local JS, chunks, and OpenAPI files.",
      toolCalls: [
        toolCall(
          "read-jadx-output",
          "Read",
          { file_path: decompiledPath },
          {
            type: "text",
            file: {
              content: [
                "1→ package com.example;",
                '2→ private static final String API_BASE_URL = "https://private.example.test";',
                '3→ private static final String API_KEY = "private-key-value";',
                '4→ @GET("/v1/mobile/items/%7BitemId%7D")',
                '5→ Call<Item> getItem(@Path("itemId") String id, @Query("cursor") String cursor);',
              ].join("\n"),
            },
          },
        ),
        toolCall(
          "read-client-js",
          "Read",
          { filePath: scriptPath },
          'const API_URL = "https://private.example.test"; fetch("/v1/from-js?filter=private-query");',
        ),
        toolCall(
          "read-webpack-chunk",
          "Read",
          { path: chunkPath },
          'const SECRET_TOKEN = "private-chunk-value"; axios.get("/v1/from-chunk?sort=private-sort");',
        ),
        toolCall(
          "read-openapi-json",
          "Read",
          { file_path: apiDocPath },
          {
            content: JSON.stringify({
              openapi: "3.0.0",
              paths: {
                "/v1/from-openapi/{recordId}": {
                  get: {
                    parameters: [
                      { name: "recordId", in: "path" },
                      { name: "expand", in: "query" },
                    ],
                  },
                },
              },
            }),
          },
        ),
      ],
    });

    const decompiled = localArtifact(report, decompiledPath);
    expect(decompiled).toMatchObject({
      kind: "decompiled",
      parameters: ["cursor", "itemId"],
      unreferencedParameters: ["cursor", "itemId"],
      configKeys: ["API_BASE_URL", "API_KEY"],
    });
    expect(decompiled.endpoints).toContainEqual(
      expect.objectContaining({
        method: "GET",
        path: "/v1/mobile/items/{itemId}",
        parameters: ["cursor", "itemId"],
        sources: ["decompiled"],
        tested: false,
      }),
    );
    expect(decompiled.endpoints).not.toContainEqual(
      expect.objectContaining({ path: "https://com.example/" }),
    );
    expect(decompiled).not.toHaveProperty("hostname");

    expect(localArtifact(report, scriptPath)).toMatchObject({
      kind: "js",
      endpoints: [expect.objectContaining({ path: "/v1/from-js", sources: ["js"] })],
    });
    expect(localArtifact(report, chunkPath)).toMatchObject({
      kind: "chunk",
      endpoints: [expect.objectContaining({ path: "/v1/from-chunk", sources: ["chunk"] })],
      configKeys: ["SECRET_TOKEN"],
    });
    expect(localArtifact(report, apiDocPath)).toMatchObject({
      kind: "api-doc",
      endpoints: [
        expect.objectContaining({
          method: "GET",
          path: "/v1/from-openapi/{recordId}",
          parameters: ["expand", "recordId"],
          sources: ["api-doc"],
        }),
      ],
    });
    const serialized = JSON.stringify(report);
    for (const privateValue of [
      "private.example.test",
      "private-key-value",
      "private-query",
      "private-chunk-value",
      "private-sort",
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  it("reads local artifacts from Read, Grep, and Glob records", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      toolCalls: [
        toolCall("read-local-js", "Read", { file_path: "repo/dist/app.js" }, 'fetch("/v1/read");'),
        toolCall(
          "grep-jadx-java",
          "Grep",
          { pattern: "@GET", path: "repo/jadx/sources/com/example/Api.java" },
          "repo/jadx/sources/com/example/Api.java:14:@GET(\"/v1/grep\") Call<?> list(@Query(\"limit\") int limit);",
        ),
        toolCall("glob-chunk", "Glob", { pattern: "repo/build/chunks/*.js" }, {
          filenames: ["repo/build/chunks/catalog.chunk.js"],
        }),
      ],
    });

    expect(localArtifact(report, "repo/dist/app.js")).toMatchObject({ kind: "js" });
    expect(localArtifact(report, "repo/jadx/sources/com/example/Api.java")).toMatchObject({
      kind: "decompiled",
      parameters: ["limit"],
      endpoints: [expect.objectContaining({ path: "/v1/grep", parameters: ["limit"] })],
    });
    expect(localArtifact(report, "repo/build/chunks/catalog.chunk.js")).toMatchObject({
      kind: "chunk",
      endpoints: [],
    });
  });

  it("marks target routes with their JavaScript, chunk, and OpenAPI sources", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      toolCalls: [
        toolCall(
          "fetch-target-js",
          "WebFetch",
          { url: `${TARGET}/assets/client.js` },
          { statusCode: 200, body: 'fetch("/v1/from-js");' },
        ),
        toolCall(
          "fetch-target-chunk",
          "WebFetch",
          { url: `${TARGET}/chunks/catalog.chunk.js` },
          { statusCode: 200, body: 'axios.get("/v1/from-chunk");' },
        ),
        toolCall(
          "fetch-target-openapi",
          "WebFetch",
          { url: `${TARGET}/openapi.json` },
          {
            statusCode: 200,
            body: {
              openapi: "3.0.0",
              paths: { "/v1/from-openapi": { get: {} } },
            },
          },
        ),
      ],
    });
    const endpoints = report.businessLines
      .flatMap(({ domains }) => domains)
      .find(({ hostname }) => hostname === "api.example.test")?.endpoints;

    expect(endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/v1/from-js", sources: ["js"] }),
        expect.objectContaining({ path: "/v1/from-chunk", sources: ["chunk"] }),
        expect.objectContaining({ path: "/v1/from-openapi", sources: ["api-doc"] }),
      ]),
    );
  });

  it("merges source kinds when several artifacts describe one route", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      toolCalls: [
        toolCall(
          "source-js",
          "WebFetch",
          { url: `${TARGET}/assets/client.js` },
          { statusCode: 200, body: 'fetch("/v1/shared");' },
        ),
        toolCall(
          "source-chunk",
          "WebFetch",
          { url: `${TARGET}/chunks/catalog.chunk.js` },
          { statusCode: 200, body: 'axios.get("/v1/shared");' },
        ),
        toolCall(
          "source-openapi",
          "WebFetch",
          { url: `${TARGET}/openapi.json` },
          {
            statusCode: 200,
            body: { openapi: "3.0.0", paths: { "/v1/shared": { get: {} } } },
          },
        ),
      ],
    });
    const endpoint = report.businessLines
      .flatMap(({ domains }) => domains)
      .find(({ hostname }) => hostname === "api.example.test")
      ?.endpoints.find(({ path }) => path === "/v1/shared");

    expect(endpoint).toMatchObject({
      method: "GET",
      sources: ["api-doc", "chunk", "js"],
      tested: false,
    });
  });

  it("attributes a local JADX read to a preceding completed reverse-engineering command", () => {
    const sourcePath = "C:/analysis/jadx/sources/com/example/Service.java";
    const report = analyzeExecutionCoverage({
      request: "Review the JADX output from this application.",
      toolCalls: [
        toolCall(
          "jadx-command",
          "Bash",
          { command: "jadx -d C:/analysis/jadx application.apk" },
          { status: "completed", exitCode: 0, stdout: "" },
        ),
        toolCall(
          "read-jadx-file",
          "Read",
          { file_path: sourcePath },
          '@GET("/v1/profile") Call<?> profile(@Query("view") String view);',
        ),
      ],
    });

    const artifact = localArtifact(report, sourcePath);
    expect(artifact).toMatchObject({
      kind: "decompiled",
      parameters: ["view"],
      endpoints: [
        expect.objectContaining({
          method: "GET",
          path: "/v1/profile",
          parameters: ["view"],
          sources: ["decompiled"],
        }),
      ],
    });
    expect(artifact).not.toHaveProperty("hostname");
  });

  it("reads a local artifact after a completed collection command without a target URL", () => {
    const sourcePath = "C:/analysis/jadx/sources/com/example/Routes.java";
    const report = analyzeExecutionCoverage({
      request: "Continue the current goal.",
      toolCalls: [
        toolCall(
          "collect-jadx-output",
          "Bash",
          { command: "jadx -d C:/analysis/jadx application.apk" },
          { status: "completed", exitCode: 0, stdout: "" },
        ),
        toolCall(
          "read-collected-file",
          "Read",
          { file_path: sourcePath },
          '@GET("/v1/history") Call<?> history(@Query("cursor") String cursor);',
        ),
      ],
    });

    expect(report.targetHostnames).toBeUndefined();
    expect(localArtifact(report, sourcePath)).toMatchObject({
      kind: "decompiled",
      parameters: ["cursor"],
      endpoints: [expect.objectContaining({ path: "/v1/history", parameters: ["cursor"] })],
    });
    expect(localArtifact(report, sourcePath)).not.toHaveProperty("hostname");
  });

  it("attributes downloaded scripts to their recorded hosts", () => {
    const apiFile = "C:/analysis/downloads/app.js";
    const cdnFile = "C:/analysis/downloads/vendor.chunk.js";
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      toolCalls: [
        toolCall(
          "curl-download-api-script",
          "Bash",
          {
            command:
              'curl -sS -o "C:/analysis/downloads/app.js" "https://api.example.test/assets/app.js"',
          },
          { status: "completed", exitCode: 0, stdout: "" },
        ),
        toolCall("read-api-script", "Read", { file_path: apiFile }, 'const API_KEY = "private-api-key";'),
        toolCall(
          "wget-download-cdn-chunk",
          "Bash",
          {
            command:
              'wget -O "C:/analysis/downloads/vendor.chunk.js" "https://cdn.example.test/chunks/vendor.chunk.js"',
          },
          { status: "completed", exitCode: 0, stdout: "" },
        ),
        toolCall(
          "read-cdn-chunk",
          "Read",
          { file_path: cdnFile },
          'const SENTRY_DSN = "private-cdn-value";',
        ),
      ],
    });

    expect(localArtifact(report, apiFile)).toMatchObject({
      kind: "js",
      hostname: "api.example.test",
    });
    expect(localArtifact(report, cdnFile)).toMatchObject({
      kind: "chunk",
      hostname: "cdn.example.test",
    });
    expect(report.businessLines.flatMap(({ domains }) => domains)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hostname: "api.example.test", role: "target" }),
        expect.objectContaining({ hostname: "cdn.example.test", role: "intel" }),
      ]),
    );
    expect(report.hasGaps).toBe(false);
    expect(JSON.stringify(report)).not.toContain("private-api-key");
    expect(JSON.stringify(report)).not.toContain("private-cdn-value");
  });

  it("redacts URL-shaped values in JavaScript payloads, headers, and query parameters", () => {
    const jsPath = "repo/dist/client.js";
    const javaPath = "repo/jadx/sources/com/example/Api.java";
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      toolCalls: [
        toolCall(
          "read-js-payload",
          "Read",
          { file_path: jsPath },
          [
            "axios.post('/api/items', {returnTo:'https://api.example.test/api/MUST_NOT_RENDER'});",
            "axios.post(resolveUrl(base, id), {returnTo:'https://api.example.test/api/DYNAMIC_PRIVATE'});",
          ].join("\n"),
        ),
        toolCall(
          "read-okhttp-builder",
          "Read",
          { file_path: javaPath },
          [
            '@GET("/api/items") Call<?> list(@Query("page") String page) {',
            'return request.addHeader("Authorization", "https://api.example.test/api/HEADER_PRIVATE")',
            '.addQueryParameter("page", "https://api.example.test/api/QUERY_PRIVATE"); }',
          ].join("\n"),
        ),
      ],
    });

    expect(localArtifact(report, jsPath)).toMatchObject({
      endpoints: [expect.objectContaining({ method: "POST", path: "/api/items" })],
    });
    expect(localArtifact(report, javaPath)).toMatchObject({
      endpoints: [expect.objectContaining({ method: "GET", path: "/api/items" })],
    });
    const serialized = JSON.stringify(report);
    for (const secretPath of [
      "/api/MUST_NOT_RENDER",
      "/api/DYNAMIC_PRIVATE",
      "/api/HEADER_PRIVATE",
      "/api/QUERY_PRIVATE",
    ]) {
      expect(serialized).not.toContain(secretPath);
    }
    expect(serialized).toContain('"returnTo"');
    expect(serialized).toContain('"page"');
  });

  it("keeps Android manifest metadata names and declared paths without namespace or value URLs", () => {
    const manifestPath = "C:/analysis/apk/AndroidManifest.xml";
    const report = analyzeExecutionCoverage({
      request: "Review the decompiled Android manifest from this application.",
      toolCalls: [
        toolCall(
          "read-android-manifest",
          "Read",
          { file_path: manifestPath },
          [
            '<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:app="http://schemas.android.com/apk/res-auto">',
            "  <application>",
            '    <meta-data android:name="apiKey" android:value="https://api.example.test/api/PRIVATE_MANIFEST" />',
            '    <activity android:name=".CatalogActivity"><intent-filter><data android:scheme="https" android:host="catalog.example.test" android:path="/catalog" /></intent-filter></activity>',
            "  </application>",
            "</manifest>",
          ].join("\n"),
        ),
      ],
    });
    const artifact = localArtifact(report, manifestPath);

    expect(artifact).toMatchObject({
      configKeys: ["apiKey"],
      endpoints: [expect.objectContaining({ path: "/catalog" })],
    });
    expect(artifact.endpoints).toHaveLength(1);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("schemas.android.com");
    expect(serialized).not.toContain("PRIVATE_MANIFEST");
  });

  it("does not turn URL-shaped values in local JSON or Java properties into routes", () => {
    const jsonPath = "C:/analysis/config/runtime.json";
    const propertiesPath = "C:/analysis/jadx/sources/com/example/Settings.java";
    const report = analyzeExecutionCoverage({
      request: "Review offline decompiled application configuration.",
      toolCalls: [
        toolCall(
          "read-local-json",
          "Read",
          { file_path: jsonPath },
          '{"token":"private","content":"https://api.example.test/api/PRIVATE_CONTENT"}',
        ),
        toolCall(
          "read-java-properties",
          "Read",
          { file_path: propertiesPath },
          'properties.setProperty("secretKey", "https://api.example.test/api/PROPERTY_PRIVATE");',
        ),
      ],
    });
    const json = localArtifact(report, jsonPath);
    const properties = localArtifact(report, propertiesPath);

    expect(json.configKeys).toContain("token");
    expect(json.endpoints).toEqual([]);
    expect(properties.configKeys).toContain("secretKey");
    expect(properties.endpoints).toEqual([]);
    const serialized = JSON.stringify(report);
    for (const privateValue of ["private", "PRIVATE_CONTENT", "PROPERTY_PRIVATE"]) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  it("ignores unknown tools and incomplete local reads", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      toolCalls: [
        toolCall(
          "running-read",
          "Read",
          { file_path: "repo/dist/incomplete.js" },
          'fetch("/v1/unfinished");',
          "running",
        ),
        toolCall(
          "failed-read",
          "Read",
          { file_path: "repo/jadx/sources/Failed.java" },
          '@GET("/v1/failed")',
          "error",
        ),
        toolCall(
          "unknown-tool",
          "InspectEverything",
          { path: "repo/dist/unknown.js" },
          'fetch("https://api.example.test/v1/unknown");',
        ),
      ],
    });

    expect(report.localArtifacts ?? []).toEqual([]);
    expect(report.businessLines.flatMap(({ domains }) => domains).flatMap(({ endpoints }) => endpoints)).toEqual(
      [],
    );
    expect(report.businessLines.flatMap(({ domains }) => domains).map(({ hostname }) => hostname)).toEqual([
      "api.example.test",
    ]);
  });

  it("normalizes encoded paths and keeps only parameter names from recorded requests", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      toolCalls: [
        toolCall(
          "encoded-route",
          "WebFetch",
          { url: `${TARGET}/v1/items/%7BitemId%7D?filter=private%2Bvalue` },
          { statusCode: 200 },
        ),
      ],
    });

    const endpoint = report.businessLines
      .flatMap(({ domains }) => domains)
      .find(({ hostname }) => hostname === "api.example.test")
      ?.endpoints.find(({ path }) => path === "/v1/items/{itemId}");
    expect(endpoint).toMatchObject({
      method: "GET",
      parameters: ["filter"],
      tested: true,
    });
    expect(JSON.stringify(report)).not.toContain("private+value");
  });

  it("excludes a route with a matching skipped Fact without marking it tested", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      messages: [
        { role: "assistant", text: "[Fact: skipped GET /v1/help: excluded from this session]" },
      ],
      toolCalls: [
        toolCall("pending-help-route", "WebFetch", { url: `${TARGET}/v1/help` }, undefined, "pending"),
        toolCall("completed-items-route", "WebFetch", { url: `${TARGET}/v1/items` }, { statusCode: 200 }),
      ],
    });

    const endpoints = report.businessLines.flatMap(({ domains }) => domains).flatMap(({ endpoints: items }) => items);
    expect(endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/help", tested: false, skipped: true }),
    );
    expect(endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/items", tested: true }),
    );
    expect(report.facts).toContain("skipped GET /v1/help: excluded from this session");
    expect(report.hasGaps).toBe(false);
  });

  it("supports Chinese skip prefixes and comma-separated multi-item skip facts", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${TARGET}.`,
      messages: [
        {
          role: "assistant",
          text: [
            "[Fact: 跳过 /v1/dict、/v1/health：静态接口，与目标无关]",
            "[Fact: skipped GET /v1/meta, GET /v1/ping: low-value read-only endpoints]",
          ].join("\n"),
        },
      ],
      toolCalls: [
        toolCall("pending-dict", "WebFetch", { url: `${TARGET}/v1/dict` }, undefined, "pending"),
        toolCall("pending-health", "WebFetch", { url: `${TARGET}/v1/health` }, undefined, "pending"),
        toolCall("pending-meta", "WebFetch", { url: `${TARGET}/v1/meta` }, undefined, "pending"),
        toolCall("pending-ping", "WebFetch", { url: `${TARGET}/v1/ping` }, undefined, "pending"),
        toolCall("verified-admin", "WebFetch", { url: `${TARGET}/v1/admin` }, { statusCode: 403 }),
      ],
    });

    const endpoints = report.businessLines
      .flatMap(({ domains }) => domains)
      .flatMap(({ endpoints: items }) => items);
    for (const path of ["/v1/dict", "/v1/health", "/v1/meta", "/v1/ping"]) {
      expect(endpoints).toContainEqual(
        expect.objectContaining({ path, tested: false, skipped: true }),
      );
    }
    expect(endpoints).toContainEqual(expect.objectContaining({ path: "/v1/admin", tested: true }));
    expect(report.hasGaps).toBe(false);
  });

  it("does not apply a skipped Fact when its route matches multiple target hosts", () => {
    const report = analyzeExecutionCoverage({
      request: "Review API coverage for https://api.example.test and https://docs.example.test.",
      messages: [
        { role: "assistant", text: "[Fact: skipped GET /v1/help: route is ambiguous]" },
      ],
      toolCalls: [
        toolCall("api-help", "WebFetch", { url: `${TARGET}/v1/help` }, undefined, "pending"),
        toolCall(
          "docs-help",
          "WebFetch",
          { url: "https://docs.example.test/v1/help" },
          undefined,
          "pending",
        ),
      ],
    });
    const domains = report.businessLines.flatMap(({ domains: items }) => items);

    for (const hostname of ["api.example.test", "docs.example.test"]) {
      const endpoint = domains
        .find((domain) => domain.hostname === hostname)
        ?.endpoints.find(({ path }) => path === "/v1/help");
      expect(endpoint).toMatchObject({ tested: false });
      expect(endpoint).not.toHaveProperty("skipped");
    }
    expect(report.hasGaps).toBe(true);
  });

  it("does not create a coverage report for a coding session with open TodoWrite items", () => {
    const report = analyzeExecutionCoverage({
      request: "Write unit tests for the API coverage analyzer.",
      goalObjective: "/goal Review API coverage for https://old.example.test.",
      todos: [{ content: "Review API routes later", status: "in_progress" }],
      toolCalls: [
        toolCall(
          "old-session-request",
          "WebFetch",
          { url: "https://old.example.test/v1/items" },
          { statusCode: 200 },
        ),
      ],
    });

    expect(report).toEqual({
      businessLines: [],
      openIntents: [],
      facts: [],
      hasGaps: false,
    });
  });

  it("retains plaintext test attempts, config values, and notes only when includeLocalDetails is enabled", () => {
    const input = {
      request: `Review API coverage for ${TARGET}.`,
      messages: [
        {
          role: "assistant" as const,
          text: "[Fact: Tested token=abc123 against https://api.example.test/v1/items?page=invalid]",
        },
      ],
      toolCalls: [
        toolCall(
          "bash-post",
          "Bash",
          {
            command:
              'curl -sS -i -X POST -d \'{"role":"admin"}\' "https://api.example.test/v1/items?debug=true"',
          },
          {
            status: "completed",
            exitCode: 0,
            stdout: 'HTTP/1.1 403 Forbidden\r\n\r\n{"error":"admin required"}',
          },
        ),
        toolCall(
          "read-xml",
          "Read",
          { file_path: "jadx/res/values/strings.xml" },
          '<resources><string name="api_key">PLAIN_XML_KEY_123</string></resources>',
        ),
      ],
    };

    const llmReport = analyzeExecutionCoverage(input);
    const localReport = analyzeExecutionCoverage({ ...input, includeLocalDetails: true });

    const llmEndpoint = llmReport.businessLines[0]?.domains[0]?.endpoints.find(
      (entry) => entry.method === "POST" && entry.path === "/v1/items",
    );
    const localEndpoint = localReport.businessLines[0]?.domains[0]?.endpoints.find(
      (entry) => entry.method === "POST" && entry.path === "/v1/items",
    );
    expect(llmEndpoint?.attempts).toBeUndefined();
    expect(JSON.stringify(llmReport)).not.toContain("PLAIN_XML_KEY_123");
    expect(JSON.stringify(llmReport)).not.toContain("abc123");

    expect(localEndpoint?.attempts).toEqual([
      expect.objectContaining({
        tool: "Bash",
        method: "POST",
        url: "https://api.example.test/v1/items?debug=true",
        body: '{"role":"admin"}',
        status: 403,
        completed: true,
      }),
    ]);
    expect(localEndpoint?.attempts?.[0]?.command).toContain("curl -sS -i -X POST");
    expect(localEndpoint?.attempts?.[0]?.responsePreview).toContain("admin required");
    expect(localReport.facts).toContain(
      "Tested token=abc123 against https://api.example.test/v1/items?page=invalid",
    );
    expect(localReport.localArtifacts?.[0]?.configKeys).toContain("api_key = PLAIN_XML_KEY_123");
  });
});
