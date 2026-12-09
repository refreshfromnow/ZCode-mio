import { describe, expect, it } from "vitest";
import { analyzeExecutionCoverage } from "@zcode/shared/execution-coverage";
import type { ExecutionCoverage } from "@zcode/shared/execution-coverage";
import { coverageGapText } from "../../src/runtime/execution-coverage/contract.js";

describe("execution coverage formatting", () => {
  it("lists uncovered script parameter names and paths for a covered domain without values", () => {
    const report = analyzeExecutionCoverage({
      request: "Review API coverage for https://api.example.test.",
      toolCalls: [
        {
          toolCallId: "coverage-format-valid-page",
          toolName: "WebFetch",
          input: { url: "https://api.example.test/v1/items?page=QUERY_PAGE_SECRET" },
          output: { statusCode: 200 },
          status: "completed",
        },
        {
          toolCallId: "coverage-format-invalid-page",
          toolName: "WebFetch",
          input: { url: "https://api.example.test/v1/items?page=QUERY_INVALID_SECRET" },
          output: { statusCode: 422 },
          status: "completed",
        },
        {
          toolCallId: "coverage-format-openapi",
          toolName: "WebFetch",
          input: { url: "https://api.example.test/openapi.json" },
          output: {
            statusCode: 200,
            body: {
              openapi: "3.0.0",
              paths: {
                "/v1/items": { get: { parameters: [{ name: "page", in: "query" }] } },
              },
            },
          },
          status: "completed",
        },
        {
          toolCallId: "coverage-format-script",
          toolName: "WebFetch",
          input: { url: "https://api.example.test/assets/app.js" },
          output: {
            statusCode: 200,
            body: [
              'new URL(location.href).searchParams.get("page");',
              'new URL(location.href).searchParams.get("filter");',
              'fetch("/v1/items?token=SCRIPT_PARAM_SECRET_VALUE");',
            ].join("\n"),
          },
          status: "completed",
        },
      ],
    });

    const domain = report.businessLines
      .flatMap((line) => line.domains)
      .find((item) => item.hostname === "api.example.test");
    expect(domain?.covered).toBe(true);
    expect(domain?.scripts).toEqual([
      {
        path: "/assets/app.js",
        parameters: ["filter", "page", "token"],
        unreferencedParameters: ["filter", "token"],
      },
    ]);

    const text = coverageGapText(report);
    expect(text).toContain("api.example.test");
    expect(text).toContain("/assets/app.js");
    expect(text).toContain('"filter"');
    expect(text).toContain('"token"');
    expect(text).not.toContain('"page"');
    expect(text).not.toContain("QUERY_PAGE_SECRET");
    expect(text).not.toContain("QUERY_INVALID_SECRET");
    expect(text).not.toContain("SCRIPT_PARAM_SECRET_VALUE");
  });

  it("summarizes each root domain with stable counts, deduplicated script names, and detailed gaps", () => {
    const report: ExecutionCoverage = {
      businessLines: [
        {
          rootDomain: "zeta.org",
          domains: [
            {
              hostname: "api.zeta.org",
              checks: { http: true, parameterBoundary: true, openApi: true },
              endpoints: [
                {
                  method: "GET",
                  path: "/v1/catalog",
                  parameters: ["cursor"],
                  tested: false,
                },
              ],
              scripts: [],
              covered: false,
            },
          ],
        },
        {
          rootDomain: "example.test",
          domains: [
            {
              hostname: "ui.example.test",
              checks: { http: false, parameterBoundary: false, openApi: false },
              endpoints: [
                {
                  method: "POST",
                  path: "/v1/search",
                  parameters: ["term", "mode"],
                  tested: false,
                },
              ],
              scripts: [
                {
                  path: "/assets/a.js",
                  parameters: ["shared", "filter"],
                  unreferencedParameters: ["shared", "filter"],
                },
              ],
              covered: false,
            },
            {
              hostname: "www.example.test",
              checks: { http: true, parameterBoundary: true, openApi: true },
              endpoints: [
                {
                  method: "GET",
                  path: "/v1/home",
                  parameters: [],
                  tested: true,
                },
              ],
              scripts: [],
              covered: true,
            },
            {
              hostname: "api.example.test",
              checks: { http: true, parameterBoundary: true, openApi: false },
              endpoints: [
                {
                  method: "GET",
                  path: "/v1/pending",
                  parameters: ["zeta", "alpha"],
                  tested: false,
                },
                {
                  method: "GET",
                  path: "/v1/items",
                  parameters: ["page", "limit"],
                  tested: true,
                },
              ],
              scripts: [
                {
                  path: "/assets/z.js",
                  parameters: ["token", "shared", "page"],
                  unreferencedParameters: ["token", "shared"],
                },
              ],
              covered: false,
            },
          ],
        },
      ],
      openIntents: ["Review the zeta response.", "Check the alpha response."],
      facts: ["PRIVATE_FACT_VALUE_MUST_NOT_APPEAR"],
      hasGaps: true,
    };

    const text = coverageGapText(report);

    expect(text).toContain("example.test (covered domains 1/3, tested endpoints 2/4)");
    expect(text).toContain("zeta.org (covered domains 0/1, tested endpoints 0/1)");
    expect(text).toContain(
      'JS parameter names absent from recorded API requests: "filter", "shared", "token"',
    );
    expect(text).toContain('GET "/v1/pending" (parameters: "alpha", "zeta")');
    expect(text).toContain('POST "/v1/search" (parameters: "mode", "term")');
    expect(text).toContain('GET "/v1/catalog" (parameters: "cursor")');
    expect(text).toContain("api.example.test (unverified: OpenAPI document)");
    expect(text).toContain(
      "ui.example.test (unverified: HTTP connectivity, route parameter boundary, OpenAPI document)",
    );
    expect(text).toContain('"Check the alpha response."\n"Review the zeta response."');
    expect(text).not.toContain("PRIVATE_FACT_VALUE_MUST_NOT_APPEAR");

    expect(text.indexOf("example.test (covered domains")).toBeLessThan(
      text.indexOf("zeta.org (covered domains"),
    );
    expect(text.indexOf("JS parameter names absent")).toBeLessThan(
      text.indexOf("api.example.test (unverified"),
    );
    expect(text.indexOf("api.example.test (unverified")).toBeLessThan(
      text.indexOf("ui.example.test (unverified"),
    );
    expect(text.indexOf('"Check the alpha response."')).toBeLessThan(
      text.indexOf('"Review the zeta response."'),
    );
    expect(text.match(/"shared"/gu)).toHaveLength(3);
  });

  it("redacts private values in open questions and JSON-escapes angle brackets", () => {
    const report: ExecutionCoverage = {
      businessLines: [],
      openIntents: [
        "Review https://api.example.test/v1/items?token=URL_QUERY_SECRET.",
        "Review Authorization: Bearer AUTH_HEADER_SECRET.",
        "Review filter=FIELD_VALUE_SECRET.",
        "Compare <alpha> with <beta>.",
      ],
      facts: [],
      hasGaps: true,
    };

    const text = coverageGapText(report);

    expect(text).toContain("https://api.example.test/v1/items");
    expect(text).toContain("Authorization: [redacted]");
    expect(text).toContain("filter=[redacted]");
    expect(text).toContain('"Compare \\u003calpha\\u003e with \\u003cbeta\\u003e."');
    expect(text).not.toContain("URL_QUERY_SECRET");
    expect(text).not.toContain("AUTH_HEADER_SECRET");
    expect(text).not.toContain("FIELD_VALUE_SECRET");
    expect(text).not.toContain("<alpha>");
    expect(text).not.toContain("<beta>");
  });

  it("keeps annotations, native todos and HTTP facts safe in the report before rendering", () => {
    const report = analyzeExecutionCoverage(
      {
        request: "Review API coverage for https://api.example.test.",
        messages: [
          {
            role: "assistant",
            text: [
              "[Fact: Received a response. Cookie: private-cookie]",
              '[Intent: Review filter="private text" on https://user:private-login@api.example.test/items/private-path-id?key=private-query; GET api.example.test/items/private-schemeless; /items/private-relative; access_token: private-key]',
            ].join("\n"),
          },
        ],
        todos: [{ content: "核对响应正文：private-body", status: "pending" }],
        toolCalls: [
          {
            toolCallId: "schema",
            toolName: "WebFetch",
            input: { url: "https://api.example.test/openapi.json" },
            output: {
              status: 200,
              body: {
                openapi: "3.0.0",
                paths: { "/items/{id}": { get: {} } },
              },
            },
            status: "completed",
          },
          {
            toolCallId: "item",
            toolName: "WebFetch",
            input: { url: "https://api.example.test/items/private-path-id" },
            output: {
              status: 403,
              headers: { Authorization: "Bearer private-auth" },
              body: { credential: "https://api.example.test/private-response-url" },
            },
            status: "completed",
          },
        ],
      },
      "transcript",
    );

    expect(report.facts).toContain("GET api.example.test/items/{id} -> HTTP 403");
    expect(report.openIntents).toHaveLength(2);
    expect(JSON.stringify(report)).toContain("api.example.test/items/{id}");
    expect(JSON.stringify(report)).toContain("/items/{id}");

    const reportText = JSON.stringify(report);
    const rendered = coverageGapText(report);
    for (const value of [
      "private-cookie",
      "private-login",
      "private text",
      "private-path-id",
      "private-query",
      "private-schemeless",
      "private-relative",
      "private-key",
      "private-body",
      "private-auth",
      "private-response-url",
    ]) {
      expect(reportText).not.toContain(value);
      expect(rendered).not.toContain(value);
    }
    expect(rendered).toContain("api.example.test/items/{id}");
    expect(rendered).toContain("/items/{id}");
  });

  it("ranks explicitly targeted domains before alphabetically earlier uncovered domains", () => {
    const report: ExecutionCoverage = {
      targetHostnames: ["zebra.example.test"],
      businessLines: [
        {
          rootDomain: "example.test",
          domains: [
            {
              hostname: "alpha.example.test",
              checks: { http: false, parameterBoundary: false, openApi: false },
              endpoints: [],
              scripts: [],
              covered: false,
            },
            {
              hostname: "zebra.example.test",
              checks: { http: false, parameterBoundary: false, openApi: false },
              endpoints: [
                {
                  method: "GET",
                  path: "/v1/home",
                  parameters: [],
                  tested: true,
                },
              ],
              scripts: [
                {
                  path: "/assets/app.js",
                  parameters: ["legacy"],
                  unreferencedParameters: ["legacy"],
                },
              ],
              covered: false,
            },
          ],
        },
      ],
      openIntents: [],
      facts: [],
      hasGaps: true,
    };

    const text = coverageGapText(report);

    expect(text.indexOf("zebra.example.test (unverified")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("zebra.example.test (unverified")).toBeLessThan(
      text.indexOf("alpha.example.test (unverified"),
    );
  });

  it("redacts asset-shaped secrets from passive JavaScript and facts", () => {
    const fakeValues = {
      secretKey: "https://assets.example.test/private/secret-key-fake-01",
      accessKey: "https://assets.example.test/private/access-key-fake-02",
      queryValue: "https://assets.example.test/private/query-value-fake-03",
      headerValue: "https://assets.example.test/private/header-value-fake-04",
      factValue: "https://assets.example.test/private/fact-value-fake-05",
    };
    const scriptBody = [
      `const config = { nested: [{ secretKey: { value: "${fakeValues.secretKey}" }, accessKey: ["${fakeValues.accessKey}"] }] };`,
      'const url = new URL("/v1/items", location.origin);',
      `url.searchParams.set("pageToken", "${fakeValues.queryValue}");`,
      'const headers = new Headers();',
      `headers.set("Authorization", "${fakeValues.headerValue}");`,
    ].join("\n");
    const report = analyzeExecutionCoverage({
      request: "Review API coverage for https://api.example.test.",
      messages: [
        {
          role: "assistant",
          text: `[Fact: appKey: { value: ${fakeValues.factValue} }]`,
        },
      ],
      toolCalls: [
        {
          toolCallId: "target-api",
          toolName: "WebFetch",
          input: { url: "https://api.example.test/v1/items" },
          output: { statusCode: 200 },
          status: "completed",
        },
        {
          toolCallId: "passive-script",
          toolName: "WebFetch",
          input: { url: "https://assets.example.test/assets/app.js" },
          output: { statusCode: 200, body: scriptBody },
          status: "completed",
        },
      ],
    });
    const script = report.businessLines
      .flatMap((line) => line.domains)
      .find((domain) => domain.hostname === "assets.example.test")
      ?.scripts.find((item) => item.path === "/assets/app.js");
    expect(script?.parameters).toContain("pageToken");

    const reportText = JSON.stringify(report);
    const rendered = coverageGapText(report);
    for (const value of Object.values(fakeValues)) {
      const path = new URL(value).pathname;
      expect(reportText).not.toContain(value);
      expect(rendered).not.toContain(value);
      expect(reportText).not.toContain(path);
      expect(rendered).not.toContain(path);
    }
  });
});
