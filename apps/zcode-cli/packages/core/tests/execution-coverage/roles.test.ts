import { describe, expect, it } from "vitest";
import {
  analyzeExecutionCoverage,
  type CoverageToolCall,
  type ExecutionCoverage,
} from "@zcode/shared/execution-coverage";
import {
  coverageGapText,
  coverageReminder,
} from "../../src/runtime/execution-coverage/contract.js";

function getDomain(report: ExecutionCoverage, hostname: string) {
  const domain = report.businessLines
    .flatMap((line) => line.domains)
    .find((candidate) => candidate.hostname === hostname);
  if (!domain) throw new Error(`Expected ${hostname} in the execution coverage report`);
  return domain;
}

function fetchRecord(toolCallId: string, url: string, output: unknown): CoverageToolCall {
  return {
    toolCallId,
    toolName: "WebFetch",
    input: { url },
    output,
    status: "completed",
  };
}

describe("execution coverage target and passive intelligence roles", () => {
  it("limits gaps to explicit targets and keeps same-root assets as redacted references", () => {
    const targetCalls: CoverageToolCall[] = [
      fetchRecord("target-openapi", "https://api.example.test/openapi.json", {
        statusCode: 200,
        body: {
          openapi: "3.0.0",
          paths: {
            "/v1/items": { get: { parameters: [{ name: "page", in: "query" }] } },
            "/v1/search": { get: { parameters: [{ name: "filter", in: "query" }] } },
          },
        },
      }),
      fetchRecord(
        "target-page-valid",
        "https://api.example.test/v1/items?page=TARGET_VALID_SECRET",
        { statusCode: 200, body: { result: "TARGET_BODY_SECRET" } },
      ),
      fetchRecord(
        "target-page-invalid",
        "https://api.example.test/v1/items?page=TARGET_INVALID_SECRET",
        { statusCode: 422 },
      ),
      fetchRecord(
        "target-filter",
        "https://api.example.test/v1/search?filter=TARGET_FILTER_SECRET",
        { statusCode: 200 },
      ),
      fetchRecord("target-script", "https://ui.example.test/assets/app.js", {
        statusCode: 200,
        body: [
          'new URL(location.href).searchParams.get("page");',
          'new URL(location.href).searchParams.get("filter");',
          'new URL(location.href).searchParams.get("targetMissing");',
        ].join("\n"),
      }),
    ];
    const intelligenceCalls: CoverageToolCall[] = [
      fetchRecord(
        "intel-endpoint",
        "https://sentry.example.test/v1/search?targetMissing=INTEL_QUERY_SECRET",
        {
          statusCode: 200,
          headers: { Authorization: "Bearer INTEL_HEADER_SECRET" },
          body: { credential: "INTEL_BODY_SECRET" },
        },
      ),
      fetchRecord(
        "intel-script",
        "https://intel-user:INTEL_URL_AUTH_SECRET@sentry.example.test/assets/app.mjs?bypassOnly=INTEL_SCRIPT_QUERY_SECRET#INTEL_FRAGMENT_SECRET",
        {
          statusCode: 200,
          headers: { Cookie: "INTEL_COOKIE_SECRET" },
          body: [
            'new URL(location.href).searchParams.get("bypassOnly");',
            'const config = { AUTH_TOKEN: "INTEL_CONFIG_SECRET", SENTRY_DSN: "INTEL_DSN_SECRET" };',
            'import "./runtime.mjs";',
            "//# sourceMappingURL=./app.js.map",
            'import "/chunks/runtime";',
            'fetch("/v1/private", {',
            '  headers: { "Cookie": "https://sentry.example.test/assets/COOKIE_PRIVATE.js", "Authorization": "https://sentry.example.test/assets/AUTHORIZATION_PRIVATE.js" },',
            '  body: JSON.stringify({ note: "https://sentry.example.test/assets/JSON_BODY_PRIVATE.js" }),',
            "});",
          ].join("\n"),
        },
      ),
      fetchRecord("unrelated-root", "https://outside.test/v1/private?token=OUTSIDE_QUERY_SECRET", {
        statusCode: 200,
      }),
    ];
    const input = {
      request: "Continue the current goal.",
      goalObjective: "/goal Review this site's API coverage.",
      messages: [
        {
          role: "assistant" as const,
          text: "Earlier records mention https://outside.test/v1/old.",
        },
        {
          role: "assistant" as const,
          text: "[Intent: Inspect Response body: https://sentry.example.test/assets/INTENT_BODY_PRIVATE.js]",
        },
        {
          role: "user" as const,
          text: "Review API coverage for https://api.example.test and https://ui.example.test.",
        },
      ],
    };
    const targetOnly = analyzeExecutionCoverage({ ...input, toolCalls: targetCalls });
    const report = analyzeExecutionCoverage({
      ...input,
      toolCalls: [...targetCalls, ...intelligenceCalls],
    });

    expect(report.targetHostnames).toEqual(["api.example.test", "ui.example.test"]);
    expect(report.businessLines.map((line) => line.rootDomain)).toEqual(["example.test"]);
    expect(report.businessLines[0]?.domains.map((domain) => domain.hostname)).toEqual([
      "api.example.test",
      "sentry.example.test",
      "ui.example.test",
    ]);
    expect(getDomain(report, "api.example.test")).toMatchObject({ role: "target", covered: true });
    expect(getDomain(report, "ui.example.test")).toMatchObject({ role: "target", covered: false });
    expect(getDomain(report, "sentry.example.test")).toMatchObject({
      role: "intel",
      covered: false,
    });
    expect(getDomain(report, "api.example.test").checks).toEqual({
      http: true,
      parameterBoundary: true,
      openApi: true,
    });
    expect(getDomain(report, "ui.example.test").scripts).toContainEqual(
      expect.objectContaining({
        parameters: ["filter", "page", "targetMissing"],
        unreferencedParameters: ["targetMissing"],
      }),
    );
    expect(getDomain(report, "sentry.example.test").endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/search", parameters: ["targetMissing"], tested: true }),
    );
    expect(getDomain(report, "sentry.example.test").scripts).toContainEqual(
      expect.objectContaining({
        path: "/assets/app.mjs",
        parameters: expect.arrayContaining(["bypassOnly", "note"]),
        intelClues: ["AUTH_TOKEN", "SENTRY_DSN"],
      }),
    );
    expect(report.hasGaps).toBe(targetOnly.hasGaps);
    expect(getDomain(report, "ui.example.test").scripts).toEqual(
      getDomain(targetOnly, "ui.example.test").scripts,
    );
    expect(report.hasGaps).toBe(true);
    expect(report.businessLines.some((line) => line.rootDomain === "outside.test")).toBe(false);

    const reportText = coverageGapText(report);
    const targetText = coverageGapText(report, "targets");
    const reminder = coverageReminder(reportText, 4, {
      goal: {
        status: "active",
        objective: "/goal Review this site's API coverage.",
      },
    });
    const intelStart = reportText.indexOf(
      "Same-business-line passive intel (collect JS/chunks/params/key clues to inform target testing; excluded from coverage):",
    );
    expect(intelStart).toBeGreaterThan(0);
    expect(reportText.slice(0, intelStart)).not.toContain("sentry.example.test");
    expect(reportText.slice(0, intelStart)).not.toContain("/v1/private");
    expect(reportText).toContain("sentry.example.test");
    expect(reportText).toContain("/assets/app.mjs");
    expect(reportText).toContain("/assets/runtime.mjs");
    expect(reportText).toContain("/assets/app.js.map");
    expect(reportText).toContain("/chunks/runtime");
    expect(reportText).toContain('"bypassOnly"');
    expect(reportText).toContain('"AUTH_TOKEN"');
    expect(reportText).toContain('"SENTRY_DSN"');
    expect(targetText).not.toContain("sentry.example.test");
    expect(targetText).not.toContain("bypassOnly");
    expect(targetText).not.toContain("AUTH_TOKEN");
    expect(targetText).not.toContain("SENTRY_DSN");
    expect(targetText).toContain("targetMissing");
    expect(reminder).toContain("targetMissing");
    expect(reminder).toContain("passive intelligence sources only");
    expect(reminder).toContain("do not test or fuzz off-target hosts");
    expect(reminder).toContain("sentry.example.test");
    expect(reminder).toContain('"bypassOnly"');
    expect(reminder).toContain('"AUTH_TOKEN"');
    expect(reminder).toContain('"SENTRY_DSN"');
    expect(reminder).not.toContain("/v1/private");
    for (const privateValue of [
      "TARGET_VALID_SECRET",
      "TARGET_INVALID_SECRET",
      "TARGET_FILTER_SECRET",
      "TARGET_BODY_SECRET",
      "INTEL_QUERY_SECRET",
      "INTEL_HEADER_SECRET",
      "INTEL_BODY_SECRET",
      "INTEL_URL_AUTH_SECRET",
      "INTEL_SCRIPT_QUERY_SECRET",
      "INTEL_FRAGMENT_SECRET",
      "INTEL_COOKIE_SECRET",
      "INTEL_CONFIG_SECRET",
      "INTEL_DSN_SECRET",
      "INTENT_BODY_PRIVATE.js",
      "COOKIE_PRIVATE.js",
      "AUTHORIZATION_PRIVATE.js",
      "JSON_BODY_PRIVATE.js",
      "OUTSIDE_QUERY_SECRET",
    ]) {
      expect(JSON.stringify(report)).not.toContain(privateValue);
      expect(reportText).not.toContain(privateValue);
      expect(targetText).not.toContain(privateValue);
      expect(reminder).not.toContain(privateValue);
    }
  });

  it("uses all discovered session hosts as targets when no user address was supplied", () => {
    const report = analyzeExecutionCoverage({
      request: "Continue the current goal.",
      goalObjective: "/goal Review this site's API coverage.",
      messages: [
        {
          role: "assistant",
          text: "Recorded hosts: https://api.example.test/v1/items and https://docs.other.test/v1/guide.",
        },
      ],
      toolCalls: [
        fetchRecord("fallback-api", "https://api.example.test/v1/items", { statusCode: 200 }),
        fetchRecord("fallback-docs", "https://docs.other.test/v1/guide", { statusCode: 200 }),
      ],
    });

    expect(report.businessLines.map((line) => line.rootDomain)).toEqual([
      "example.test",
      "other.test",
    ]);
    expect(report.businessLines.flatMap((line) => line.domains)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hostname: "api.example.test", role: "target" }),
        expect.objectContaining({ hostname: "docs.other.test", role: "target" }),
      ]),
    );
  });

  it("keeps one complete target gap-free despite untested same-root Sentry assets", () => {
    const report = analyzeExecutionCoverage({
      request: "Review API coverage for https://api.example.test.",
      toolCalls: [
        fetchRecord("complete-openapi", "https://api.example.test/openapi.json", {
          statusCode: 200,
        }),
        fetchRecord("complete-page-valid", "https://api.example.test/v1/items?page=1", {
          statusCode: 200,
        }),
        fetchRecord("complete-page-invalid", "https://api.example.test/v1/items?page=invalid", {
          statusCode: 422,
        }),
        fetchRecord("sentry-script", "https://sentry.example.test/assets/app.mjs", {
          statusCode: 200,
          body: [
            'new URL(location.href).searchParams.get("passiveOnly");',
            'import "./runtime.mjs";',
            "//# sourceMappingURL=./app.js.map",
            'import "/chunks/runtime";',
            'const config = { SENTRY_DSN: "PRIVATE_SENTRY_VALUE" };',
            'fetch("/v1/not-tested?passiveOnly=1");',
          ].join("\n"),
        }),
      ],
    });

    expect(report.targetHostnames).toEqual(["api.example.test"]);
    expect(report.openIntents).toEqual([]);
    expect(report.hasGaps).toBe(false);
    expect(report.businessLines.map((line) => line.rootDomain)).toEqual(["example.test"]);
    expect(getDomain(report, "api.example.test")).toMatchObject({
      role: "target",
      covered: true,
      checks: { http: true, parameterBoundary: true, openApi: true },
    });
    expect(getDomain(report, "api.example.test").endpoints.every(({ tested }) => tested)).toBe(
      true,
    );
    expect(getDomain(report, "sentry.example.test")).toMatchObject({
      role: "intel",
      covered: false,
    });
    expect(getDomain(report, "sentry.example.test").endpoints).toContainEqual(
      expect.objectContaining({ path: "/v1/not-tested", tested: false }),
    );
    expect(getDomain(report, "sentry.example.test").scripts).toContainEqual(
      expect.objectContaining({
        path: "/assets/app.mjs",
        unreferencedParameters: ["passiveOnly"],
        intelClues: ["SENTRY_DSN"],
      }),
    );

    const reportText = coverageGapText(report);
    const targetsText = coverageGapText(report, "targets");
    expect(reportText).toContain("covered domains 1/1");
    expect(reportText).toContain("sentry.example.test");
    expect(reportText).toContain("/assets/runtime.mjs");
    expect(reportText).toContain("/assets/app.js.map");
    expect(reportText).toContain("/chunks/runtime");
    expect(reportText).toContain('"SENTRY_DSN"');
    expect(targetsText).not.toContain("sentry.example.test");
    expect(targetsText).not.toContain("/v1/not-tested");
    expect(targetsText).not.toContain("SENTRY_DSN");
    expect(JSON.stringify(report)).not.toContain("PRIVATE_SENTRY_VALUE");
    expect(reportText).not.toContain("PRIVATE_SENTRY_VALUE");
  });

  it("extracts passive JSON/HTML config clues, drops scriptless sibling shells, and feeds explicit CDN target endpoints", () => {
    const report = analyzeExecutionCoverage({
      request: "Review API coverage for https://api.example.test.",
      messages: [
        {
          role: "assistant",
          text: "Telemetry host https://pub.sentry.example.test/api/1/envelope/ was referenced in JS.",
        },
      ],
      toolCalls: [
        fetchRecord("target-health", "https://api.example.test/v1/health", { statusCode: 200 }),
        fetchRecord("empty-sibling-ping", "https://tn.gsp.example.test/v1/ping", {
          statusCode: 200,
          body: { ok: true },
        }),
        fetchRecord("passive-config-json", "https://mo.example.test/runtime-config.json", {
          statusCode: 200,
          body: {
            firebase: { apiKey: "PRIVATE_FIREBASE_KEY_VALUE" },
            sentry: { dsn: "PRIVATE_JSON_DSN_VALUE" },
          },
        }),
        fetchRecord("passive-html-inline", "https://portal.example.test/", {
          statusCode: 200,
          body: '<html><script>window.__CFG__ = { VITE_API_KEY: "PRIVATE_HTML_KEY_VALUE" };</script></html>',
        }),
        fetchRecord("passive-cdn-bundle", "https://cdn.example.test/assets/admin.js", {
          statusCode: 200,
          body: [
            'const cfg = { API_BASE_URL: "https://api.example.test/config-only-ignored" };',
            'fetch("https://api.example.test/v2/export", { method: "POST" });',
            'fetch("/cdn-relative-only");',
          ].join("\n"),
        }),
      ],
    });

    expect(getDomain(report, "pub.sentry.example.test")).toMatchObject({
      role: "intel",
      scripts: [],
    });
    expect(getDomain(report, "mo.example.test")).toMatchObject({
      role: "intel",
      scripts: [
        expect.objectContaining({
          path: "/runtime-config.json",
          intelClues: ["apiKey", "dsn", "sentry"],
        }),
      ],
    });
    expect(getDomain(report, "portal.example.test")).toMatchObject({
      role: "intel",
      scripts: [
        expect.objectContaining({
          path: "/",
          intelClues: ["VITE_API_KEY"],
        }),
      ],
    });
    expect(getDomain(report, "api.example.test").endpoints).toContainEqual(
      expect.objectContaining({ method: "POST", path: "/v2/export", tested: false }),
    );
    expect(getDomain(report, "api.example.test").endpoints).not.toContainEqual(
      expect.objectContaining({ path: "/config-only-ignored" }),
    );
    expect(getDomain(report, "api.example.test").endpoints).not.toContainEqual(
      expect.objectContaining({ path: "/cdn-relative-only" }),
    );

    const rendered = coverageGapText(report);
    expect(rendered).toContain("mo.example.test");
    expect(rendered).toContain("portal.example.test");
    expect(rendered).not.toContain("tn.gsp.example.test");
    expect(rendered).not.toContain("pub.sentry.example.test");
    for (const secret of [
      "PRIVATE_FIREBASE_KEY_VALUE",
      "PRIVATE_JSON_DSN_VALUE",
      "PRIVATE_HTML_KEY_VALUE",
    ]) {
      expect(JSON.stringify(report)).not.toContain(secret);
      expect(rendered).not.toContain(secret);
    }
  });
});
