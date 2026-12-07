import { describe, expect, it } from "vitest";
import { analyzeExecutionCoverage } from "@zcode/shared/execution-coverage";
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
});
