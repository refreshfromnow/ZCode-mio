import { describe, expect, it } from "vitest";
import {
  analyzeExecutionCoverage,
  type CoverageToolCall,
  type ExecutionCoverage,
} from "@zcode/shared/execution-coverage";

const baseUrl = "https://api.example.test";

function domain(report: ExecutionCoverage, hostname = "api.example.test") {
  const result = report.businessLines.flatMap((line) => line.domains)
    .find((item) => item.hostname === hostname);
  if (!result) throw new Error(`Expected ${hostname} in the report`);
  return result;
}

function fetchCall(
  toolCallId: string,
  url: string,
  output: unknown = { statusCode: 200 },
  status: CoverageToolCall["status"] = "completed",
): CoverageToolCall {
  return { toolCallId, toolName: "WebFetch", input: { url }, output, status };
}

function analyze(toolCalls: CoverageToolCall[], request = `Review API coverage for ${baseUrl}.`) {
  return analyzeExecutionCoverage({ request, toolCalls });
}

describe("execution coverage analysis regressions", () => {
  it("reports unreferenced script names as gaps without making an otherwise complete domain uncovered", () => {
    const calls = [
      fetchCall("openapi", `${baseUrl}/openapi.json`, {
        statusCode: 200,
        body: { openapi: "3.0.0", paths: {} },
      }),
      fetchCall("valid-id", `${baseUrl}/v1/items?id=7`, { statusCode: 200 }),
      fetchCall("invalid-id", `${baseUrl}/v1/items?id=invalid`, { statusCode: 422 }),
      fetchCall("script", `${baseUrl}/assets/app.js`, {
        statusCode: 200,
        body: 'new URL(location.href).searchParams.get("orphan");',
      }),
    ];

    const unreferenced = analyze(calls);
    expect(domain(unreferenced).covered).toBe(true);
    expect(domain(unreferenced).scripts).toContainEqual({
      path: "/assets/app.js",
      parameters: ["orphan"],
      unreferencedParameters: ["orphan"],
    });
    expect(unreferenced.hasGaps).toBe(true);

    const referenced = analyze([
      ...calls,
      fetchCall("use-orphan-name", `${baseUrl}/v1/reference?orphan=seen`),
    ]);
    expect(domain(referenced).covered).toBe(true);
    expect(domain(referenced).scripts).toContainEqual({
      path: "/assets/app.js",
      parameters: ["orphan"],
      unreferencedParameters: [],
    });
    expect(referenced.hasGaps).toBe(false);
  });

  it("parses curl transport flags and value options without exposing credentials or values", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        {
          toolCallId: "historical-curl",
          toolName: "Bash",
          input: {
            command:
              'curl -k -sS -L -i --fail --compressed --max-time 5 --connect-timeout 2 -H "Accept: application/json" -A "coverage-test-agent" -b "session=cookie-secret" -e "https://api.example.test/reference" -w "status:%{http_code}" -o "private-output.json" -u "reader:credential" --resolve "api.example.test:443:127.0.0.1" --request POST --data-urlencode "filter=a|b" --url "https://reader:auth-secret@api.example.test/v1/search?token=private-token"',
          },
          output: { status: 200, exitCode: 0, stdout: "HTTP/1.1 200 OK" },
          status: "completed",
        },
      ],
    });

    expect(domain(report).endpoints).toContainEqual({
      method: "POST",
      path: "/v1/search",
      parameters: ["filter", "token"],
      tested: true,
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("reader");
    expect(serialized).not.toContain("credential");
    expect(serialized).not.toContain("auth-secret");
    expect(serialized).not.toContain("cookie-secret");
    expect(serialized).not.toContain("private-token");
    expect(serialized).not.toContain("a|b");
    expect(serialized).not.toContain("coverage-test-agent");
    expect(serialized).not.toContain("private-output.json");
  });

  it.each([
    ["head -c 120", "-g -4 --http1.1"],
    ["head -c 120 | tail -n 1", "-6 --http2"],
    ["jq .", ""],
    ["grep -m 1 summary", ""],
    ["rg -m 1 summary", ""],
    ["cut -c 1-120", ""],
    ["sed -n '1,3p'", ""],
    ["tr -s ' '", ""],
    ["wc -l", ""],
  ])("accepts a display-only curl pipeline: %s", (displayPipeline, curlFlags) => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        {
          toolCallId: `curl-display-${displayPipeline}`,
          toolName: "Bash",
          input: {
            command: `curl -k -b "session=private-cookie" ${curlFlags} -sS "${baseUrl}/v1/summary?format=short" | ${displayPipeline}`,
          },
          output: { status: 200, exitCode: 0, stdout: "HTTP/1.1 200 OK" },
          status: "completed",
        },
      ],
    });
    expect(domain(report).endpoints).toContainEqual(
      expect.objectContaining({ method: "GET", path: "/v1/summary", tested: true }),
    );
    expect(JSON.stringify(report)).not.toContain("private-cookie");
  });

  it("rejects unlisted display tools and shell composition syntax without executing it", () => {
    const url = `${baseUrl}/v1/private?token=do-not-report`;
    const tick = String.fromCharCode(96);
    const commands = [
      `curl -sS "${baseUrl}/v1/private" | python -c 'print(1)'`,
      `curl -sS "${url}"; echo complete`,
      `curl -sS "${url}" && echo complete`,
      `curl -sS "${url}" || echo complete`,
      `curl -sS "${baseUrl}/v1/private" $(echo path)`,
      `curl -sS "${baseUrl}/v1/private" ${tick}echo path${tick}`,
      `curl -sS "${baseUrl}/v1/private"\necho complete`,
    ];

    for (const [index, command] of commands.entries()) {
      const report = analyzeExecutionCoverage({
        request: `Review API coverage for ${baseUrl}.`,
        toolCalls: [
          {
            toolCallId: `unsafe-command-${index}`,
            toolName: "Bash",
            input: { command },
            output: { status: 200, exitCode: 0, stdout: "HTTP/1.1 200 OK" },
            status: "completed",
          },
        ],
      });
      expect(domain(report).checks.http).toBe(false);
      expect(domain(report).endpoints).not.toContainEqual(
        expect.objectContaining({ path: "/v1/private", tested: true }),
      );
      expect(JSON.stringify(report)).not.toContain("do-not-report");
    }
  });

  it.each([400, 422])("pairs any 2xx response with HTTP %i when one parameter changes", (status) => {
    const report = analyze([
      fetchCall("business-error-2xx", `${baseUrl}/v1/items?page=invalid`, {
        statusCode: 201,
        body: { success: false, error: "invalid page" },
      }),
      fetchCall("http-rejection", `${baseUrl}/v1/items?page=valid`, {
        statusCode: status,
        body: { success: true },
      }),
    ]);
    expect(domain(report).checks.parameterBoundary).toBe(true);
  });

  it.each([
    ["errcode zero and nonzero", { errcode: 0, data: [] }, { errcode: 7, message: "invalid" }],
    ["missing and present error", { data: [] }, { error: { message: "invalid" } }],
    ["ok true and false", { ok: true }, { ok: false }],
    ["success true and false", { success: true }, { success: false }],
  ])("pairs two HTTP 200 bodies with one explicit business success and failure: %s", (_label, successBody, failureBody) => {
    const report = analyze([
      fetchCall("application-success", `${baseUrl}/v1/items?page=valid`, {
        statusCode: 200,
        body: successBody,
      }),
      fetchCall("application-failure", `${baseUrl}/v1/items?page=invalid`, {
        statusCode: 200,
        body: failureBody,
      }),
    ]);
    expect(domain(report).checks.parameterBoundary).toBe(true);
  });

  it("reads paired JSON business outcomes from native Bash HTTP stdout", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        {
          toolCallId: "bash-errcode-zero",
          toolName: "Bash",
          input: { command: `curl -sS "${baseUrl}/v1/items?page=valid"` },
          output: {
            status: "completed",
            exitCode: 0,
            stdout: "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"errcode\":0}",
          },
          status: "completed",
        },
        {
          toolCallId: "bash-errcode-nonzero",
          toolName: "Bash",
          input: { command: `curl -sS "${baseUrl}/v1/items?page=invalid"` },
          output: {
            status: "completed",
            exitCode: 0,
            stdout: "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"errcode\":9}",
          },
          status: "completed",
        },
      ],
    });

    expect(domain(report).checks.parameterBoundary).toBe(true);
  });

  it.each([
    ["both successful", { errcode: 0 }, { success: true }],
    ["both failed", { errcode: 1 }, { error: "invalid" }],
  ])("does not infer a business boundary when both HTTP 200 bodies are %s", (_label, firstBody, secondBody) => {
    const report = analyze([
      fetchCall("first-200", `${baseUrl}/v1/items?page=first`, {
        statusCode: 200,
        body: firstBody,
      }),
      fetchCall("second-200", `${baseUrl}/v1/items?page=second`, {
        statusCode: 200,
        body: secondBody,
      }),
    ]);
    expect(domain(report).checks.parameterBoundary).toBe(false);
  });

  it("rejects boundary pairs that change more than one parameter", () => {
    const report = analyze([
      fetchCall("changed-page-sort-ok", `${baseUrl}/v1/items?page=1&sort=asc`, {
        statusCode: 200,
      }),
      fetchCall("changed-two-parameters", `${baseUrl}/v1/items?page=bad&sort=desc`, {
        statusCode: 422,
      }),
    ]);
    expect(domain(report).checks.parameterBoundary).toBe(false);
  });

  it.each([
    ["GraphQL", "/graphql"],
    ["GraphiQL", "/graphiql"],
    ["actuator", "/actuator"],
    ["actuator mappings", "/actuator/mappings"],
    ["actuator OpenAPI", "/actuator/openapi"],
    ["API docs", "/v4/api-docs"],
    ["api-docs", "/v3/api-docs"],
  ])("recognizes the %s documentation route", (_label, path) => {
    const report = analyze([fetchCall(`documentation-${path}`, `${baseUrl}${path}`)]);
    expect(domain(report).checks.openApi).toBe(true);
  });

  it("does not treat a bare version path as an OpenAPI documentation route", () => {
    const report = analyze([fetchCall("versioned-api", `${baseUrl}/v4`)]);
    expect(domain(report).checks.openApi).toBe(false);
  });

  it.each(["梳理", "排查", "盘点", "分析"])("recognizes Chinese API review intent: %s", (verb) => {
    const report = analyzeExecutionCoverage({
      request: `${verb} ${baseUrl} 的 API 接口`,
    });
    expect(report.businessLines.flatMap((line) => line.domains).map(({ hostname }) => hostname))
      .toContain("api.example.test");
  });

  it("does not activate coverage analysis for a CODE_TASK request", () => {
    const report = analyzeExecutionCoverage({
      request: "Write API coverage analyzer tests for https://api.example.test.",
    });
    expect(report.businessLines).toEqual([]);
    expect(report.hasGaps).toBe(false);
  });

  it("does not treat a request to analyze API client code as a site coverage review", () => {
    const report = analyzeExecutionCoverage({
      request: "请分析这段 API 客户端代码，参考 https://api.example.test/docs。",
    });
    expect(report.businessLines).toEqual([]);
    expect(report.hasGaps).toBe(false);
  });
});
