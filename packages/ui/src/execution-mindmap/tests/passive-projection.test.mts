import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  conversationRowSchema,
  type ConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import enUSAppMessages from "@/i18n/locales/en-US.js";
import jaJPAppMessages from "@/i18n/locales/ja-JP.js";
import koKRAppMessages from "@/i18n/locales/ko-KR.js";
import ruRUAppMessages from "@/i18n/locales/ru-RU.js";
import zhCNAppMessages from "@/i18n/locales/zh-CN.js";
import type { MindmapProjection } from "../contract.js";
import { coverageFromProjection } from "../projection.js";
import { buildMindmap, type MapNode } from "../tree.js";
import enUS from "../locales/en-US.js";
import jaJP from "../locales/ja-JP.js";
import koKR from "../locales/ko-KR.js";
import ruRU from "../locales/ru-RU.js";
import zhCN from "../locales/zh-CN.js";

function rowBase(rowId: number) {
  return {
    rowId,
    turnId: "passive-projection-test-turn",
    createdAt: rowId,
    createdAtSeq: rowId,
  };
}

function userInputRow(rowId: number, text: string): ConversationRow {
  return conversationRowSchema.parse({
    ...rowBase(rowId),
    kind: "userInput",
    text,
    origin: "realUser",
  });
}

function assistantTextRow(rowId: number, text: string): ConversationRow {
  return conversationRowSchema.parse({
    ...rowBase(rowId),
    kind: "assistantText",
    text,
    state: "complete",
  });
}

function readRow(rowId: number, path: string, output: string): ConversationRow {
  const input = { file_path: path };
  return conversationRowSchema.parse({
    ...rowBase(rowId),
    kind: "toolCall",
    toolCallId: `passive-projection-read-${rowId}`,
    toolName: "Read",
    status: "success",
    inputText: JSON.stringify(input),
    input,
    output: { text: output },
  });
}

function allNodes(root: MapNode): MapNode[] {
  return [root, ...(root.children ?? []).flatMap(allNodes)];
}

type LocaleMessages = Record<string, string>;

function testIntl(messages: LocaleMessages = {}) {
  return {
    formatMessage: ({ id }: { id: string }, values?: Record<string, string | number>) =>
      Object.entries(values ?? {}).reduce(
        (message, [key, value]) => message.replaceAll(`{${key}}`, String(value)),
        messages[id] ?? id,
      ),
  };
}

const localConfigSource = [
  'export const API_BASE_URL = "/v1";',
  'export const API_TOKEN = "LOCAL_SECRET_VALUE_MUST_NOT_RENDER";',
  'export function listItems() {',
  '  const page = new URLSearchParams(location.search).get("page");',
  '  return fetch("/v1/items?" + new URLSearchParams({ page }));',
  '}',
].join("\n");

function hasVisibleMindmapData(projection: MindmapProjection): boolean {
  const { stats } = buildMindmap(projection, testIntl());
  return Object.values(stats).some((count) => count > 0);
}

describe("passive projection", () => {
  it("shows safe local-file activity as passive artifacts without inventing a domain", () => {
    const projection = coverageFromProjection(
      [
        userInputRow(1, "Review the local service configuration and routes safely."),
        assistantTextRow(
          2,
          "[Intent: identify the local API base path.] [Fact: The file reads the page query parameter.]",
        ),
        readRow(3, "src/client.js", localConfigSource),
      ],
      undefined,
    );
    const artifacts = projection.report.localArtifacts ?? [];
    assert.equal(artifacts.length, 1);
    const artifact = artifacts[0]!;
    assert.equal(artifact.path, "src/client.js");
    assert.equal(artifact.kind, "js");
    assert.ok(Array.isArray(artifact.endpoints));
    assert.ok(Array.isArray(artifact.parameters));
    assert.ok(Array.isArray(artifact.configKeys));
    assert.ok(Array.isArray(artifact.unreferencedParameters));
    assert.ok(artifact.configKeys.includes("API_BASE_URL = /v1"));
    assert.ok(artifact.configKeys.includes("API_TOKEN = LOCAL_SECRET_VALUE_MUST_NOT_RENDER"));
    assert.ok(artifact.parameters.includes("page"));
    assert.ok(artifact.unreferencedParameters.includes("page"));
    assert.ok(
      artifact.endpoints.some(
        ({ method, path }) => method === "GET" && path === "/v1/items",
      ),
    );
    assert.equal(projection.report.businessLines.length, 0);
    assert.deepEqual(projection.targets, []);

    const mindmap = buildMindmap(projection, testIntl());
    assert.deepEqual(mindmap.tree.children?.map(({ id }) => id), [
      "domains",
      "intel",
      "intents",
      "facts",
    ]);
    assert.equal(mindmap.stats.domains, 0);
    assert.equal(mindmap.stats.intel, 1);
    assert.ok(
      allNodes(mindmap.tree).some(
        (node) => node.kind === "script" && node.label === artifact.path,
      ),
    );
    const localRouteNode = allNodes(mindmap.tree).find(
      (node) => node.kind === "endpoint" && node.label === "GET /v1/items",
    );
    assert.ok(localRouteNode?.subtitle?.includes("executionMindmap.untested"));
  });

  it("leaves ordinary coding and chat turns without a mind map", () => {
    const coding = coverageFromProjection(
      [
        userInputRow(1, "Fix the API client by adding retries."),
        assistantTextRow(2, "I will inspect the client before changing it."),
        readRow(3, "src/client.js", localConfigSource),
      ],
      undefined,
    );
    const chat = coverageFromProjection(
      [userInputRow(1, "Thanks for the explanation."), assistantTextRow(2, "You're welcome.")],
      undefined,
    );

    for (const projection of [coding, chat]) {
      assert.equal(hasVisibleMindmapData(projection), false);
      assert.deepEqual(projection.report.businessLines, []);
      assert.equal(projection.report.localArtifacts?.length ?? 0, 0);
      assert.deepEqual(projection.report.openIntents, []);
      assert.deepEqual(projection.report.facts, []);
    }
  });

  it("translates the global setting in all five locales", () => {
    for (const messages of [
      enUSAppMessages,
      jaJPAppMessages,
      koKRAppMessages,
      ruRUAppMessages,
      zhCNAppMessages,
    ]) {
      assert.ok(messages["settings.executionMindmap"]);
      assert.equal(messages["settings.executionMindmap"], messages["executionMindmap.title"]);
      assert.ok(messages["settings.executionMindmapDescription"]?.includes("/goal"));
      assert.ok(messages["settings.executionMindmapSaveError"]);
    }
  });

  it("renders source labels for endpoints and scripts in all five locales", () => {
    const sources = ["js", "chunk", "api-doc", "decompiled"] as const;
    const localeMessages = {
      "en-US": enUS,
      "ja-JP": jaJP,
      "ko-KR": koKR,
      "ru-RU": ruRU,
      "zh-CN": zhCN,
    } satisfies Record<string, LocaleMessages>;
    const sourceIds = sources.map((source) => `executionMindmap.source.${source}`);
    const projection = {
      targets: ["https://api.example.test"],
      report: {
        targetHostnames: ["api.example.test"],
        businessLines: [
          {
            rootDomain: "example.test",
            domains: [
              {
                hostname: "api.example.test",
                role: "target",
                endpoints: sources.map((source, index) => ({
                  method: "GET",
                  path: `/source-${index}`,
                  parameters: [],
                  tested: false,
                  sources: [source],
                })),
                scripts: [],
                covered: false,
              },
              {
                hostname: "static.example.test",
                role: "intel",
                endpoints: [],
                scripts: sources.map((kind, index) => ({
                  path: `/asset-${index}`,
                  kind,
                  parameters: [],
                  unreferencedParameters: [],
                })),
                covered: true,
              },
            ],
          },
        ],
        openIntents: [],
        facts: [],
        hasGaps: true,
      },
    } satisfies MindmapProjection;

    for (const [locale, messages] of Object.entries(localeMessages)) {
      for (const id of sourceIds) {
        assert.ok(messages[id]?.trim(), `${locale} is missing ${id}`);
        assert.notEqual(messages[id], id, `${locale} falls back to the message id for ${id}`);
      }
      const mindmap = buildMindmap(projection, testIntl(messages));
      const nodes = allNodes(mindmap.tree);
      for (const sourceId of sourceIds) {
        const label = messages[sourceId]!;
        assert.ok(
          nodes.some((node) => node.kind === "endpoint" && node.subtitle?.includes(label)),
          `${locale} does not render endpoint source ${sourceId}`,
        );
        assert.ok(
          nodes.some((node) => node.kind === "script" && node.subtitle?.includes(label)),
          `${locale} does not render script source ${sourceId}`,
        );
      }
    }
  });

  it("keeps skipped endpoints distinct from verified endpoints", () => {
    const projection = {
      targets: ["https://api.example.test"],
      report: {
        businessLines: [
          {
            rootDomain: "example.test",
            domains: [
              {
                hostname: "api.example.test",
                role: "target",
                endpoints: [
                  { method: "GET", path: "/verified", parameters: [], tested: true },
                  {
                    method: "GET",
                    path: "/skipped",
                    parameters: [],
                    tested: false,
                    skipped: true,
                  },
                ],
                scripts: [],
                covered: true,
              },
            ],
          },
        ],
        openIntents: [],
        facts: [],
        hasGaps: false,
      },
    } satisfies MindmapProjection;
    const mindmap = buildMindmap(projection, testIntl());
    const verified = allNodes(mindmap.tree).find(
      ({ kind, label }) => kind === "endpoint" && label === "GET /verified",
    );
    const skipped = allNodes(mindmap.tree).find(
      ({ kind, label }) => kind === "endpoint" && label === "GET /skipped",
    );

    assert.equal(mindmap.stats.gaps, 0);
    assert.ok(verified?.subtitle?.includes("executionMindmap.tested"));
    assert.ok(skipped?.subtitle?.includes("executionMindmap.skipped"));
    assert.equal(skipped?.subtitle?.includes("executionMindmap.tested"), false);
  });
});
