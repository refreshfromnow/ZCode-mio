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

function bashCall(
  toolCallId: string,
  command: string,
  output: unknown,
  status: CoverageToolCall["status"] = "completed",
): CoverageToolCall {
  return { toolCallId, toolName: "Bash", input: { command }, output, status };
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

  it("keeps curl -G data options as GET query parameters and redacts their values", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        bashCall(
          "curl-get-options",
          `curl -g -sS -L --compressed --max-time 5 --connect-timeout 2 -H "Accept: application/json" -A "agent-private" -b "session=cookie-private" -u "reader:credential-private" -G --data-urlencode "filter=secret filter" --data "page=2" --url "https://reader:auth-private@api.example.test/v1/search?token=query-private"`,
          { status: "completed", exitCode: 0, stdout: "HTTP/1.1 200 OK" },
        ),
      ],
    });

    expect(domain(report).endpoints).toContainEqual({
      method: "GET",
      path: "/v1/search",
      parameters: ["filter", "page", "token"],
      tested: true,
    });
    const serialized = JSON.stringify(report);
    for (const secret of [
      "secret filter",
      "query-private",
      "cookie-private",
      "credential-private",
      "auth-private",
      "agent-private",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("keeps curl option values attached to their flags and encodes data-urlencode values", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        bashCall(
          "curl-short-option-bundle",
          `curl -sSG -D short-headers-private.log -c short-cookie-private.jar -x proxy-private --data-urlencode "filter=a&shadow=private" --url "${baseUrl}/v1/get-short"`,
          { status: "completed", exitCode: 0, stdout: "HTTP/1.1 200 OK" },
        ),
        bashCall(
          "curl-long-options",
          `curl --silent --get --dump-header long-headers-private.log --cookie-jar long-cookie-private.jar --proxy proxy-private --data-urlencode "filter=b&shadow=private" --path-as-is --max-redirs 3 --connect-to "api.example.test:443:127.0.0.1" --http1.0 --url "${baseUrl}/v1/get-long"`,
          { status: "completed", exitCode: 0, stdout: "HTTP/1.1 200 OK" },
        ),
        bashCall(
          "curl-data-binary",
          `curl --silent --dump-header binary-headers-private.log --cookie-jar binary-cookie-private.jar --data-binary "payload=body-private" --path-as-is --max-redirs 3 --connect-to "api.example.test:443:127.0.0.1" --http1.0 --proxy proxy-private --url "${baseUrl}/v1/binary"`,
          { status: "completed", exitCode: 0, stdout: "HTTP/1.1 200 OK" },
        ),
      ],
    });

    expect(domain(report).endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "GET",
          path: "/v1/get-short",
          parameters: ["filter"],
          tested: true,
        }),
        expect.objectContaining({
          method: "GET",
          path: "/v1/get-long",
          parameters: ["filter"],
          tested: true,
        }),
        expect.objectContaining({
          method: "POST",
          path: "/v1/binary",
          parameters: ["payload"],
          tested: true,
        }),
      ]),
    );
    const serialized = JSON.stringify(report);
    for (const secret of [
      "shadow",
      "private",
      "proxy-private",
      "short-headers-private.log",
      "short-cookie-private.jar",
      "long-headers-private.log",
      "long-cookie-private.jar",
      "binary-headers-private.log",
      "binary-cookie-private.jar",
      "body-private",
      "127.0.0.1",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("preserves a dot segment in the literal URL when curl uses --path-as-is", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        bashCall(
          "curl-path-as-is-dot-segment",
          `curl --path-as-is "${baseUrl}/catalog/./items?view=compact"`,
          { status: "completed", exitCode: 0, stdout: "HTTP/1.1 200 OK" },
        ),
      ],
    });

    expect(domain(report).endpoints).toContainEqual({
      method: "GET",
      path: "/catalog/./items",
      parameters: ["view"],
      tested: true,
    });
    expect(domain(report).endpoints).not.toContainEqual(
      expect.objectContaining({ path: "/catalog/items", tested: true }),
    );
  });

  it("counts each request in a literal && batch with numeric exit code 0", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        bashCall(
          "literal-curl-and-batch",
          `curl -sS "${baseUrl}/v1/batch-first" && curl -sS "${baseUrl}/v1/batch-second"`,
          {
            status: "completed",
            exitCode: 0,
            stdout: "HTTP/1.1 200 OK\r\n\r\nHTTP/1.1 200 OK\r\n\r\n",
          },
        ),
      ],
    });

    expect(domain(report).endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "GET", path: "/v1/batch-first", tested: true }),
        expect.objectContaining({ method: "GET", path: "/v1/batch-second", tested: true }),
      ]),
    );
    expect(domain(report).checks.parameterBoundary).toBe(false);
  });

  it("does not pair merged HTTP headers from a batch to infer a parameter boundary", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        bashCall(
          "curl-batch-with-merged-headers",
          `curl -sS "${baseUrl}/v1/items?page=valid" && curl -sS "${baseUrl}/v1/items?page=invalid"`,
          {
            status: "completed",
            exitCode: 0,
            stdout:
              'HTTP/1.1 200 OK\r\n\r\n{"success":true}\r\nHTTP/1.1 422 Unprocessable Entity\r\n\r\n{"success":false}',
          },
        ),
      ],
    });

    expect(domain(report).endpoints).toContainEqual(
      expect.objectContaining({
        method: "GET",
        path: "/v1/items",
        parameters: ["page"],
        tested: true,
      }),
    );
    expect(domain(report).checks.parameterBoundary).toBe(false);
  });

  it("uses only the final newline-separated command's exit code without an earlier response", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        bashCall(
          "curl-newline-prefix-failure",
          `curl -sS "${baseUrl}/v1/newline-failed"\ncurl -sS "${baseUrl}/v1/newline-final"`,
          {
            status: "completed",
            exitCode: 0,
            stderr: "curl: (7) Failed to connect before the final request",
            stdout: "HTTP/1.1 200 OK\r\n\r\n{}",
          },
        ),
      ],
    });

    expect(domain(report).endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "GET", path: "/v1/newline-failed", tested: false }),
        expect.objectContaining({ method: "GET", path: "/v1/newline-final", tested: true }),
      ]),
    );
    expect(domain(report).checks.http).toBe(true);
    expect(domain(report).checks.parameterBoundary).toBe(false);
  });

  it("can confirm each earlier newline-separated HEAD request from distinct response headers", () => {
    const firstUrl = `${baseUrl}/v1/head-first`;
    const secondUrl = `${baseUrl}/v1/head-second`;
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        bashCall(
          "curl-newline-head-responses",
          `curl -I "${firstUrl}"\ncurl -I "${secondUrl}"`,
          {
            status: "completed",
            exitCode: 0,
            stdout:
              "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\nHTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n",
          },
        ),
      ],
    });

    expect(domain(report).endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "HEAD", path: "/v1/head-first", tested: true }),
        expect.objectContaining({ method: "HEAD", path: "/v1/head-second", tested: true }),
      ]),
    );
  });

  it.each([
    {
      label: "an unlisted output command",
      command: `curl -sS "${baseUrl}/v1/mixed?token=mixed-private" | python -c 'print(1)'`,
      output: { status: "completed", exitCode: 0, stdout: "HTTP/1.1 200 OK" },
      path: "/v1/mixed",
      parameters: ["token"],
    },
    {
      label: "a dynamic request value",
      command: `curl -sS "https://reader:dynamic-auth@api.example.test/v1/dynamic?page=$PAGE&token=dynamic-private"`,
      output: { status: "completed", exitCode: 0, stdout: "HTTP/1.1 200 OK" },
      path: "/v1/dynamic",
      parameters: ["page", "token"],
    },
    {
      label: "a failed shell command",
      command: `curl -sS "${baseUrl}/v1/failed?token=failed-private"`,
      output: { status: "completed", exitCode: 22, stdout: "HTTP/1.1 200 OK" },
      path: "/v1/failed",
      parameters: ["token"],
    },
  ])("discovers but does not count $label as an individually tested request", (scenario) => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [bashCall(`curl-${scenario.path}`, scenario.command, scenario.output)],
    });

    expect(domain(report).endpoints).toContainEqual({
      method: "GET",
      path: scenario.path,
      parameters: scenario.parameters,
      tested: false,
    });
    expect(domain(report).checks.http).toBe(false);
    for (const secret of [
      "mixed-private",
      "dynamic-auth",
      "dynamic-private",
      "failed-private",
      "missing-private",
    ]) {
      expect(JSON.stringify(report)).not.toContain(secret);
    }
  });

  it("does not count a literal curl batch without numeric exit code as individually tested", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        bashCall(
          "curl-batch-missing-exit-code",
          `curl -sS "${baseUrl}/v1/missing-exit-first?token=first-private" && curl -sS "${baseUrl}/v1/missing-exit-last?token=last-private"`,
          { status: "completed", stdout: "HTTP/1.1 200 OK" },
        ),
      ],
    });

    expect(domain(report).endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/v1/missing-exit-first", tested: false }),
        expect.objectContaining({ path: "/v1/missing-exit-last", tested: false }),
      ]),
    );
    expect(domain(report).checks.http).toBe(false);
    expect(JSON.stringify(report)).not.toContain("first-private");
    expect(JSON.stringify(report)).not.toContain("last-private");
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

  it.each([
    ["2>&1 between options", `curl -sS 2>&1 "${baseUrl}/v1/stderr-merge"`],
    ["2>&1 after the URL", `curl -sS "${baseUrl}/v1/stderr-merge" 2>&1`],
    ["2>/dev/null between options", `curl 2>/dev/null -sS "${baseUrl}/v1/stderr-discard"`],
    ["2>/dev/null after the URL", `curl -sS "${baseUrl}/v1/stderr-discard" 2>/dev/null`],
  ])("accepts an independent curl stderr redirect %s", (_position, command) => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        {
          toolCallId: `curl-stderr-${_position}`,
          toolName: "Bash",
          input: { command },
          output: {
            status: "completed",
            exitCode: 0,
            stdout: "HTTP/1.1 200 OK\r\n\r\n{}",
          },
          status: "completed",
        },
      ],
    });

    expect(domain(report).checks.http).toBe(true);
    expect(domain(report).endpoints).toContainEqual(
      expect.objectContaining({ tested: true, path: expect.stringMatching(/^\/v1\/stderr-/) }),
    );
  });

  it.each([
    ["file output", `curl -sS "${baseUrl}/v1/private" 2>private-error.log`],
    ["append file output", `curl -sS "${baseUrl}/v1/private" 2>>private-error.log`],
    ["extra text after a file descriptor", `curl -sS "${baseUrl}/v1/private" 2>&1extra`],
    ["a path that resembles /dev/null", `curl -sS "${baseUrl}/v1/private" 2>/dev/null/extra`],
    ["a command after an allowed redirect", `curl -sS "${baseUrl}/v1/private" 2>&1; echo complete`],
  ])("rejects unsafe or pseudo curl stderr redirection: %s", (_label, command) => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: [
        {
          toolCallId: `curl-unsafe-redirect-${_label}`,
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

  it("does not import assets from local file tools or unknown tool output", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      toolCalls: ["Read", "Grep", "Glob", "LS", "Edit", "Write", "MultiEdit", "NotebookEdit",
        "TodoRead", "TodoWrite", "Skill", "ToolSearch", "CronList", "unrecognized_tool"].map((toolName) => ({
          toolCallId: toolName,
          toolName,
          input: { path: "src/client.ts" },
          output: ["GET https://docs.example.test/v1/local-output?token=do-not-report",
            "https://api.example.test/assets/local.js"],
          status: "completed",
        })),
    });

    expect(report.businessLines.map(({ rootDomain }) => rootDomain)).toEqual(["example.test"]);
    expect(report.businessLines[0]?.domains.map(({ hostname }) => hostname)).toEqual([
      "api.example.test",
    ]);
    expect(domain(report).endpoints).toEqual([]);
    expect(domain(report).scripts).toEqual([]);
    expect(JSON.stringify(report)).not.toMatch(/do-not-report|local-output|src\/client\.ts/);
  });

  it("anchors relative JavaScript routes and script tags to the current response source", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl} and https://cdn.example.net.`,
      toolCalls: [
        fetchCall("current-api-page", `${baseUrl}/page`, {
          statusCode: 200,
          body: [
            'fetch("/api/fetch-items");',
            "axios.get('/api/axios-items');",
            'const quotedPath = "/api/quoted-items";',
            "const backtickPath = `/api/backtick-items`;",
            '<script src="/assets/app.js"></script>',
            '<script src="https://cdn.example.net/assets/vendor.js"></script>',
          ].join("\n"),
        }),
      ],
      messages: [
        {
          role: "assistant",
          text: "The page references https://api.example.test/docs and https://cdn.example.net/docs.",
        },
      ],
    });

    expect(domain(report, "api.example.test").endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "GET", path: "/api/fetch-items", tested: false }),
        expect.objectContaining({ method: "GET", path: "/api/axios-items", tested: false }),
        expect.objectContaining({ method: "GET", path: "/api/quoted-items", tested: false }),
        expect.objectContaining({ method: "GET", path: "/api/backtick-items", tested: false }),
      ]),
    );
    expect(domain(report).scripts).toContainEqual(
      expect.objectContaining({ path: "/assets/app.js", parameters: [], unreferencedParameters: [] }),
    );
    expect(domain(report, "cdn.example.net").scripts).toContainEqual(
      expect.objectContaining({
        path: "/assets/vendor.js",
        parameters: [],
        unreferencedParameters: [],
      }),
    );
    expect(domain(report, "cdn.example.net").endpoints).not.toContainEqual(
      expect.objectContaining({ path: expect.stringMatching(/^\/api\//) }),
    );
  });

  it("uses the sole in-scope source when assistant text also mentions a third-party CDN", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl}.`,
      messages: [
        {
          role: "assistant",
          text: "API schema: https://api.example.test/openapi.json; CDN asset: https://cdn.example.net/vendor.js; axios.post('/api/submit', { payload: 'private-body' }); '/api/health'",
        },
      ],
    });

    expect(domain(report).endpoints).toContainEqual(
      expect.objectContaining({ method: "POST", path: "/api/submit", tested: false }),
    );
    expect(domain(report).endpoints).not.toContainEqual(
      expect.objectContaining({ method: "GET", path: "/api/submit" }),
    );
    expect(domain(report).endpoints).toContainEqual(
      expect.objectContaining({ method: "GET", path: "/api/health", tested: false }),
    );
    expect(JSON.stringify(report)).not.toContain("private-body");
  });

  it("leaves relative routes unassigned when historical text has multiple candidate sources", () => {
    const report = analyzeExecutionCoverage({
      request: `Review API coverage for ${baseUrl} and https://cdn.example.net.`,
      messages: [
        {
          role: "assistant",
          text: 'Candidate sources: https://api.example.test/docs and https://cdn.example.net/docs; fetch("/api/ambiguous"); axios.get(`/api/also-ambiguous`);',
        },
      ],
    });

    expect(domain(report, "api.example.test").endpoints).not.toContainEqual(
      expect.objectContaining({ path: "/api/ambiguous" }),
    );
    expect(domain(report, "cdn.example.net").endpoints).not.toContainEqual(
      expect.objectContaining({ path: "/api/ambiguous" }),
    );
    expect(domain(report, "api.example.test").endpoints).not.toContainEqual(
      expect.objectContaining({ path: "/api/also-ambiguous" }),
    );
    expect(domain(report, "cdn.example.net").endpoints).not.toContainEqual(
      expect.objectContaining({ path: "/api/also-ambiguous" }),
    );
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
