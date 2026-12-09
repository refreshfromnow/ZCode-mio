import { describe, expect, it } from "vitest";
import {
  analyzeExecutionCoverage,
  recordedBashOutput,
  type CoverageToolCall,
  type ExecutionCoverage,
} from "@zcode/shared/execution-coverage";

const REQUEST = "Review API coverage for https://api.example.test";
const SUCCESS_JSON = '{"success":true}';
const SUCCESS_RESPONSE = `HTTP/1.1 200 OK\n\n${SUCCESS_JSON}`;

function bashCall(
  toolCallId: string,
  command: string,
  stdout: string,
  options: {
    exitCode?: number;
    input?: Record<string, unknown>;
    output?: Record<string, unknown>;
    status?: CoverageToolCall["status"];
  } = {},
): CoverageToolCall {
  return {
    toolCallId,
    toolName: "Bash",
    input: { command, ...options.input },
    output: {
      status: "completed",
      exitCode: options.exitCode ?? 0,
      stdout,
      ...options.output,
    },
    status: options.status ?? "completed",
  };
}

function webFetchCall(
  toolCallId: string,
  url: string,
  statusCode: number,
  headers: Record<string, string> = {},
): CoverageToolCall {
  return {
    toolCallId,
    toolName: "WebFetch",
    input: { url, headers },
    output: {
      statusCode,
      body: { success: false, cookie: "synthetic-private-cookie" },
    },
    status: "completed",
  };
}

function domainFor(
  report: ExecutionCoverage,
  hostname: string,
): ExecutionCoverage["businessLines"][number]["domains"][number] {
  const domain = report.businessLines
    .flatMap(({ domains }) => domains)
    .find((candidate) => candidate.hostname === hostname);
  if (!domain) throw new Error(`Expected ${hostname} in the execution coverage report`);
  return domain;
}

function analyze(
  toolCalls: readonly CoverageToolCall[],
  view: "review" | "transcript" = "transcript",
): ExecutionCoverage {
  return analyzeExecutionCoverage({ request: REQUEST, toolCalls }, view);
}

function displayPipelineCalls(): CoverageToolCall[] {
  return [
    bashCall(
      "pipeline-json-tool",
      "curl -sS https://api.example.test/v1/json-tool | python3 -m json.tool",
      '{\n  "success": true\n}',
    ),
    bashCall(
      "pipeline-awk",
      "curl -sS https://api.example.test/v1/awk | awk '{print}'",
      SUCCESS_JSON,
    ),
    bashCall("pipeline-sort", "curl -sS https://api.example.test/v1/sort | sort", SUCCESS_JSON),
    bashCall("pipeline-uniq", "curl -sS https://api.example.test/v1/uniq | uniq", SUCCESS_JSON),
    bashCall(
      "pipeline-tee",
      "curl -sS https://api.example.test/v1/tee | tee example.test-output.txt",
      SUCCESS_JSON,
    ),
  ];
}

function labeledCall(): CoverageToolCall {
  return bashCall(
    "labeled-doc-and-post",
    "echo docs-result; curl -sS -H 'Cookie: synthetic-private-cookie-header' -w '%{http_code}\\n' 'https://docs.example.test/openapi.json?token=synthetic-private-query'; printf '%s\\n' post-result; curl -sS -X POST -H 'Cookie: synthetic-private-cookie-header' -H 'Content-Type: application/json' -d '{\"item\":\"synthetic-private-body\"}' -w '%{http_code}\\n' 'https://api.example.test/v1/items?filter=synthetic-private-query'",
    "docs-result\n404\npost-result\n429",
  );
}

function literalLoopCall(): CoverageToolCall {
  return bashCall(
    "literal-for-loop",
    'BASE="https://api.example.test"\nfor route in /v1/first /v1/second\ndo\ncurl -sS -o /dev/null -w \'%{http_code}\\n\' "$BASE$route"\ndone',
    "200\n200",
  );
}

function unlabeledJsonLoopCall(): CoverageToolCall {
  return bashCall(
    "unlabeled-json-loop",
    'BASE="https://api.example.test"\nfor route in /v1/first /v1/second\ndo\ncurl -sS "$BASE$route"\ndone',
    `${SUCCESS_JSON}\n${SUCCESS_JSON}`,
  );
}

function clientCalls(): CoverageToolCall[] {
  return [
    bashCall(
      "python-requests",
      "python3 -c \"import requests; print(requests.get('https://api.example.test/v1/python-requests').status_code)\"",
      "200",
    ),
    bashCall(
      "python-httpx",
      "python3 -c \"import httpx; response = httpx.get('https://api.example.test/v1/python-httpx'); print(response.status_code)\"",
      "200",
    ),
    bashCall(
      "python-urllib",
      "python3 -c \"import urllib.request; print(urllib.request.urlopen('https://api.example.test/v1/python-urllib').getcode())\"",
      "200",
    ),
    bashCall(
      "node-fetch",
      "node -e \"const response = await fetch('https://api.example.test/v1/node-fetch'); console.log(response.status)\"",
      "200",
    ),
    bashCall("wget-client", "wget -qO- https://api.example.test/v1/wget", SUCCESS_JSON),
    bashCall("httpie-client", "http GET https://api.example.test/v1/httpie", SUCCESS_JSON),
    bashCall("xh-client", "xh GET https://api.example.test/v1/xh", SUCCESS_JSON),
    bashCall(
      "httpx-cli-client",
      "httpx -silent -status-code https://api.example.test/v1/httpx-cli",
      "https://api.example.test/v1/httpx-cli [200]",
    ),
  ];
}

function terminalShapeCalls(): CoverageToolCall[] {
  return [...displayPipelineCalls(), labeledCall(), literalLoopCall(), ...clientCalls()];
}

describe("analyzeExecutionCoverage transcript view", () => {
  it("accepts JSON formatting and basic display pipelines as response records", () => {
    const report = analyze(displayPipelineCalls());
    const domain = domainFor(report, "api.example.test");

    for (const path of ["/v1/json-tool", "/v1/awk", "/v1/sort", "/v1/uniq", "/v1/tee"]) {
      expect(domain.endpoints).toContainEqual(expect.objectContaining({ path, tested: true }));
    }
    expect(domain.checks.http).toBe(true);
  });

  it("matches echo and printf labels to a documentation 404 and a POST 429", () => {
    const report = analyze([labeledCall()]);
    const docs = domainFor(report, "docs.example.test");
    const api = domainFor(report, "api.example.test");

    expect(docs.checks.openApi).toBe(true);
    expect(docs.endpoints).toContainEqual(
      expect.objectContaining({
        method: "GET",
        path: "/openapi.json",
        parameters: ["token"],
        tested: true,
      }),
    );
    expect(api.endpoints).toContainEqual(
      expect.objectContaining({
        method: "POST",
        path: "/v1/items",
        parameters: ["filter", "item"],
        tested: true,
      }),
    );
    expect(report.facts).toContain("GET docs.example.test/openapi.json -> HTTP 404");
    expect(report.facts).toContain("POST api.example.test/v1/items -> HTTP 429");
    expect(JSON.stringify(report)).not.toContain("synthetic-private-cookie");
    expect(JSON.stringify(report)).not.toContain("synthetic-private-query");
    expect(JSON.stringify(report)).not.toContain("synthetic-private-body");
  });

  it("expands one literal for loop into its matching responses", () => {
    const report = analyze([literalLoopCall()]);
    const domain = domainFor(report, "api.example.test");

    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/first", tested: true }),
    );
    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/second", tested: true }),
    );
  });

  it("does not treat multiple unlabeled JSON lines from a loop as separate responses", () => {
    const report = analyze([unlabeledJsonLoopCall()]);
    const domain = domainFor(report, "api.example.test");

    expect(domain.checks.http).toBe(false);
    expect(domain.endpoints.filter(({ tested }) => tested)).toEqual([]);
  });

  it("does not interpret an echoed HTTP status as a recorded response", () => {
    const report = analyze([
      bashCall(
        "echo-fake-http-status",
        "echo 'HTTP/1.1 200 OK'",
        "HTTP/1.1 200 OK",
      ),
    ]);
    const domain = domainFor(report, "api.example.test");

    expect(domain.checks.http).toBe(false);
    expect(domain.endpoints.filter(({ tested }) => tested)).toEqual([]);
    expect(report.facts).toEqual([]);
  });

  it("records common Python, Node, and command-line HTTP clients", () => {
    const report = analyze(clientCalls());
    const domain = domainFor(report, "api.example.test");

    for (const path of [
      "/v1/python-requests",
      "/v1/python-httpx",
      "/v1/python-urllib",
      "/v1/node-fetch",
      "/v1/wget",
      "/v1/httpie",
      "/v1/xh",
      "/v1/httpx-cli",
    ]) {
      expect(domain.endpoints).toContainEqual(expect.objectContaining({ path, tested: true }));
    }
  });

  it("records and deduplicates HTTP error outcomes without exposing query or cookie values", () => {
    const statusCodes = [401, 403, 404, 405, 429, 500, 503];
    const calls = statusCodes.flatMap((statusCode) => {
      const url = `https://api.example.test/v1/status-${statusCode}${statusCode === 401 ? "?token=synthetic-private-query" : ""}`;
      return [
        webFetchCall(`status-${statusCode}`, url, statusCode, {
          Cookie: "synthetic-private-cookie-header",
        }),
        ...(statusCode === 401 ? [webFetchCall("status-401-duplicate", url, statusCode)] : []),
      ];
    });
    const report = analyze(calls);
    const domain = domainFor(report, "api.example.test");

    for (const statusCode of statusCodes) {
      const fact = `GET api.example.test/v1/status-${statusCode} -> HTTP ${statusCode}`;
      expect(report.facts).toContain(fact);
      expect(domain.endpoints).toContainEqual(
        expect.objectContaining({ path: `/v1/status-${statusCode}`, tested: true }),
      );
    }
    expect(report.facts.filter((fact) => fact.endsWith("-> HTTP 401"))).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain("synthetic-private-query");
    expect(JSON.stringify(report)).not.toContain("synthetic-private-cookie");
  });

  it("records transport failures as facts and leaves their endpoints untested", () => {
    const report = analyze([
      {
        toolCallId: "fetch-timeout",
        toolName: "WebFetch",
        input: { url: "https://api.example.test/v1/timeout" },
        output: { error: { code: "ETIMEDOUT", message: "Synthetic ETIMEDOUT" } },
        status: "error",
      },
    ]);
    const domain = domainFor(report, "api.example.test");

    expect(report.facts).toContain("GET api.example.test/v1/timeout -> timeout");
    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/timeout", tested: false }),
    );
  });

  it("does not pair parameters from insufficient, fake, or mixed labeled output", () => {
    const report = analyze([
      bashCall(
        "insufficient-output",
        "http GET https://api.example.test/v1/insufficient?id=valid; http GET https://api.example.test/v1/insufficient?id=invalid",
        SUCCESS_JSON,
      ),
      bashCall("fake-status-output", "http GET https://api.example.test/v1/fake-status", "200"),
      bashCall(
        "mixed-labeled-output",
        "echo valid-case; http GET https://api.example.test/v1/mixed?id=valid; printf '%s\\n' invalid-case; http GET https://api.example.test/v1/mixed?id=invalid",
        `valid-case\nHTTP/1.1 200 OK\n\n${SUCCESS_JSON}\ninvalid-case\nHTTP/1.1 422 Unprocessable Entity\n\n{"success":false}`,
      ),
    ]);
    const domain = domainFor(report, "api.example.test");

    expect(domain.checks.parameterBoundary).toBe(false);
    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/insufficient", tested: false }),
    );
    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/fake-status", tested: false }),
    );
    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/mixed", tested: true }),
    );
  });

  it("rejects nonzero, truncated, background, conditional, substituted, and redirected records", () => {
    const stderrResponse = `HTTP/1.1 200 OK\n\n${SUCCESS_JSON}`;
    const legacyOutput = recordedBashOutput(
      JSON.stringify({ status: "completed", exitCode: 0, stdout: "", stderr: stderrResponse }),
      { display: { output: stderrResponse, truncated: false } },
    );
    expect(legacyOutput.stdout).toBe("");

    const report = analyze([
      bashCall("nonzero-exit", "http GET https://api.example.test/v1/nonzero", SUCCESS_RESPONSE, {
        exitCode: 1,
      }),
      bashCall(
        "truncated-output",
        "curl -sS https://api.example.test/v1/truncated | python3 -m json.tool",
        SUCCESS_JSON,
        { output: { stdoutTruncated: true } },
      ),
      bashCall(
        "background-call",
        "http GET https://api.example.test/v1/background",
        SUCCESS_RESPONSE,
        {
          input: { run_in_background: true },
          output: { backgroundTaskId: "synthetic-background-id" },
        },
      ),
      bashCall(
        "or-conditional",
        "http GET https://api.example.test/v1/conditional || echo fallback",
        SUCCESS_RESPONSE,
      ),
      bashCall(
        "command-substitution",
        "http GET \"https://api.example.test/v1/substitution?value=$(printf%201)\"",
        SUCCESS_RESPONSE,
      ),
      bashCall(
        "output-redirection",
        "http GET https://api.example.test/v1/redirection > example.test-output.txt",
        SUCCESS_RESPONSE,
      ),
      {
        toolCallId: "stderr-only-response",
        toolName: "Bash",
        input: {
          command:
            "curl -sS https://api.example.test/v1/stderr-only | python3 -m json.tool",
        },
        output: legacyOutput,
        status: "completed",
      },
    ]);
    const domain = domainFor(report, "api.example.test");

    expect(domain.checks.http).toBe(false);
    expect(domain.endpoints.filter(({ tested }) => tested)).toEqual([]);
    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/stderr-only", tested: false }),
    );
    expect(report.facts.some((fact) => fact.includes("HTTP 200"))).toBe(false);
  });

  it("accepts Python probe scripts with options, multi-import setup, and literal path loops", () => {
    const singleWithOptions = bashCall(
      "python-options-single",
      [
        "python3 - <<'PY'",
        "import requests, urllib3",
        "urllib3.disable_warnings()",
        'hdrs = {"User-Agent": "probe"}',
        'r = requests.get("https://api.example.test/v1/single-opt", verify=False, allow_redirects=False, headers=hdrs, timeout=5)',
        "print(r.status_code)",
        "PY",
      ].join("\n"),
      "200",
    );
    const loopWithSession = bashCall(
      "python-session-loop",
      [
        "python3 - <<'PY'",
        "import requests",
        "import urllib3",
        "urllib3.disable_warnings()",
        'base = "https://api.example.test"',
        'paths = ["/v1/loop-a", "/openapi.json", "/v1/loop-rate"]',
        "s = requests.Session()",
        "s.verify = False",
        "for p in paths:",
        "    r = s.get(base + p, allow_redirects=False, timeout=5)",
        "    print(p, r.status_code)",
        "PY",
      ].join("\n"),
      "/v1/loop-a 200\n/openapi.json 404\n/v1/loop-rate 429",
    );
    const inlineFstringLoop = bashCall(
      "python-fstring-loop",
      [
        "python3 - <<'PY'",
        "import httpx",
        'for p in ["/v1/inline-x", "/v1/inline-y"]:',
        '    r = httpx.get(f"https://api.example.test{p}", follow_redirects=False)',
        '    print(f"{p} {r.status_code}")',
        "PY",
      ].join("\n"),
      "/v1/inline-x 200\n/v1/inline-y 403",
    );
    const twoLineLoop = bashCall(
      "python-two-line-loop",
      [
        "python3 - <<'PY'",
        "import requests",
        'for p in ["/v1/direct-1", "/v1/direct-2"]:',
        '    print(p, requests.get("https://api.example.test" + p, verify=False).status_code)',
        "PY",
      ].join("\n"),
      "/v1/direct-1 200\n/v1/direct-2 500",
    );
    const mismatchedLoop = bashCall(
      "python-mismatched-loop",
      [
        "python3 - <<'PY'",
        "import requests",
        'for p in ["/v1/mismatch-a", "/v1/mismatch-b"]:',
        '    r = requests.get("https://api.example.test" + p, verify=False)',
        "    print(p, r.status_code)",
        "PY",
      ].join("\n"),
      "/v1/other-path 200\n/v1/mismatch-b 200",
    );

    const report = analyze([
      singleWithOptions,
      loopWithSession,
      inlineFstringLoop,
      twoLineLoop,
      mismatchedLoop,
    ]);
    const domain = domainFor(report, "api.example.test");

    expect(domain.checks.http).toBe(true);
    expect(domain.checks.openApi).toBe(true);
    expect(domain.checks.parameterBoundary).toBe(false);
    for (const path of [
      "/v1/single-opt",
      "/v1/loop-a",
      "/openapi.json",
      "/v1/loop-rate",
      "/v1/inline-x",
      "/v1/inline-y",
      "/v1/direct-1",
      "/v1/direct-2",
    ]) {
      expect(domain.endpoints).toContainEqual(expect.objectContaining({ path, tested: true }));
    }
    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/mismatch-a", tested: false }),
    );
    expect(domain.endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/mismatch-b", tested: false }),
    );
    expect(report.facts).toContain("GET api.example.test/openapi.json -> HTTP 404");
    expect(report.facts).toContain("GET api.example.test/v1/loop-rate -> HTTP 429");
    expect(report.facts).toContain("GET api.example.test/v1/inline-y -> HTTP 403");
    expect(report.facts).toContain("GET api.example.test/v1/direct-2 -> HTTP 500");
  });

  it("expands multi-statement bash for loops with labels and path-prefixed curl write-out", () => {
    const labeledLoop = bashCall(
      "bash-labeled-for-loop",
      [
        'BASE="https://api.example.test"',
        "for route in /v1/echo-a /v1/echo-b; do",
        '  echo "=== $route ==="',
        '  curl -sS -i -H "Cookie: synthetic-private-cookie" "$BASE$route?token=synthetic-private-query"',
        "done",
      ].join("\n"),
      [
        "=== /v1/echo-a ===",
        "HTTP/1.1 200 OK",
        "",
        SUCCESS_JSON,
        "=== /v1/echo-b ===",
        "HTTP/1.1 404 Not Found",
        "",
        '{"error":"missing"}',
      ].join("\n"),
    );
    const writeOutLoop = bashCall(
      "bash-writeout-path-loop",
      [
        'BASE="https://api.example.test"',
        "for route in /v1/wo-first /v1/wo-second; do",
        '  curl -sS -o /dev/null -w "$route %{http_code}\\n" "$BASE$route"',
        "done",
      ].join("\n"),
      "/v1/wo-first 200\n/v1/wo-second 429",
    );
    const statusFirstWriteOutLoop = bashCall(
      "bash-writeout-status-first-loop",
      [
        'BASE="https://api.example.test"',
        "for route in /v1/sf-first /v1/sf-second; do",
        '  curl -sS -o /dev/null -w "%{http_code} $route\\n" "$BASE$route"',
        "done",
      ].join("\n"),
      "200 /v1/sf-first\n403 /v1/sf-second",
    );

    const report = analyze([labeledLoop, writeOutLoop, statusFirstWriteOutLoop]);
    const domain = domainFor(report, "api.example.test");

    for (const path of [
      "/v1/echo-a",
      "/v1/echo-b",
      "/v1/wo-first",
      "/v1/wo-second",
      "/v1/sf-first",
      "/v1/sf-second",
    ]) {
      expect(domain.endpoints).toContainEqual(expect.objectContaining({ path, tested: true }));
    }
    expect(report.facts).toContain("GET api.example.test/v1/echo-b -> HTTP 404");
    expect(report.facts).toContain("GET api.example.test/v1/wo-second -> HTTP 429");
    expect(report.facts).toContain("GET api.example.test/v1/sf-second -> HTTP 403");
    expect(JSON.stringify(report)).not.toContain("synthetic-private-cookie");
    expect(JSON.stringify(report)).not.toContain("synthetic-private-query");
  });

  it("keeps transcript-only shell records unconfirmed in review mode", () => {
    const calls = terminalShapeCalls();
    const transcript = analyze(calls, "transcript");
    const review = analyze(calls, "review");
    const transcriptEndpoints = transcript.businessLines.flatMap(({ domains }) =>
      domains.flatMap(({ endpoints }) => endpoints),
    );
    const reviewApi = domainFor(review, "api.example.test");

    expect(transcriptEndpoints.length).toBeGreaterThan(0);
    expect(transcriptEndpoints.every(({ tested }) => tested)).toBe(true);
    expect(reviewApi.checks.http).toBe(false);
    expect(reviewApi.endpoints.filter(({ tested }) => tested)).toEqual([]);
    expect(review.facts).toEqual([]);
  });
});
