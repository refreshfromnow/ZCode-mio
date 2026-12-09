import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { TID_SIDE_PANE_TOGGLE, TID_WORKSPACE_HEADER } from "@zcode/shared/test-ids";
import {
  clearAppData,
  DEFAULT_WORKSPACE,
  getE2EAppDataPaths,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { seedProviderReadinessTaskIndexFixture } from "#e2e/helpers/provider-readiness-history-fixture";
import { selectV4TaskById, startNewV4Draft } from "#e2e/helpers/v4-conversation";

const SESSION_ID = "sess_e2e_execution_mindmap_history";
const SESSION_TITLE = "E2E_EXECUTION_MINDMAP_HISTORY";
const TARGET_URL = "https://api.example.test/v1/items?page=1";
const INTEL_SCRIPT_URL = "https://static.example.test/runtime-config.js?tenant=fixture";
const INTEL_HOSTNAME = "static.example.test";
const INTEL_SECRET_VALUE = "SYNTHETIC_CONFIG_VALUE_MUST_NOT_RENDER";
const DOMAIN_NODE_ID = "domains/example.test/api.example.test";
const TESTED_ENDPOINT_NODE_ID = `${DOMAIN_NODE_ID}/GET%20%2Fv1%2Fitems`;
const UNTESTED_ENDPOINT_NODE_ID = `${DOMAIN_NODE_ID}/GET%20%2Fv1%2Farchive`;
const TARGET_OBJECTIVE = `Assess API security coverage for ${TARGET_URL}.`;
const MINDMAP_CAPSULE_SELECTOR =
  '[data-testid="composer-status-row"] [data-status-capsule="mindmap"]';
const INITIAL_USER_TEXT =
  "Review API coverage for the target website. Goal: verify the items page parameter. [Intent: confirm page handling.]";
const HISTORY_TURNS = 32;

function insertMessage(
  database: DatabaseSync,
  message: {
    data: Record<string, unknown>;
    id: string;
    timeCreated: number;
    timeUpdated: number;
  },
) {
  database
    .prepare(
      "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
    )
    .run(
      message.id,
      SESSION_ID,
      message.timeCreated,
      message.timeUpdated,
      JSON.stringify(message.data),
    );
}

function insertPart(
  database: DatabaseSync,
  part: {
    data: Record<string, unknown>;
    id: string;
    messageId: string;
    timestamp: number;
  },
) {
  database
    .prepare(
      "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      part.id,
      part.messageId,
      SESSION_ID,
      part.timestamp,
      part.timestamp,
      JSON.stringify(part.data),
    );
}

/** Seed an isolated local transcript directly, with a fixed trace id and no network calls. */
function seedExecutionMindmapHistory(homeDir: string, workspacePath: string) {
  const storageRoot = join(homeDir, ".zcode");
  const database = new DatabaseSync(join(storageRoot, "cli", "db", "db.sqlite"));
  const createdAt = Date.now() - 120_000;
  const completedAt = createdAt + HISTORY_TURNS * 1_000;
  const title = SESSION_TITLE;
  database.exec("BEGIN IMMEDIATE");
  try {
    database.prepare("DELETE FROM session_target WHERE session_id = ?").run(SESSION_ID);
    database.prepare("DELETE FROM session WHERE id = ?").run(SESSION_ID);
    database
      .prepare(
        `INSERT INTO session (
          id, project_id, workspace_id, parent_id, trace_id, task_type, slug, directory, path,
          title, title_source, title_message_id, version, share_url, summary_additions,
          summary_deletions, summary_files, summary_diffs, revert, permission, time_created,
          time_updated, time_title_updated, time_compacting, time_archived
        ) VALUES (?, ?, null, null, ?, 'interactive', ?, ?, ?, ?, 'custom', null, 'e2e', null,
          null, null, null, null, null, ?, ?, ?, ?, null, null)`,
      )
      .run(
        SESSION_ID,
        "execution-mindmap-e2e",
        "trace_execution_mindmap_e2e",
        SESSION_ID,
        workspacePath,
        workspacePath,
        title,
        JSON.stringify({ defaultMode: "build" }),
        createdAt,
        completedAt,
        createdAt,
      );
    database
      .prepare(
        `INSERT INTO session_target (
          session_id, target_id, objective, summary_title, status, token_budget,
          tokens_used, time_used_seconds, time_created, time_updated
        ) VALUES (?, ?, ?, null, 'active', null, 0, 0, ?, ?)`,
      )
      .run(
        SESSION_ID,
        "target_execution_mindmap_site_assessment",
        TARGET_OBJECTIVE,
        createdAt,
        completedAt,
      );

    for (let index = 0; index < HISTORY_TURNS; index += 1) {
      const at = createdAt + index * 1_000;
      const userId = `msg_execution_mindmap_user_${index}`;
      const assistantId = `msg_execution_mindmap_assistant_${index}`;
      const userText =
        index === 0
          ? INITIAL_USER_TEXT
          : `E2E_EXECUTION_MINDMAP_HISTORY_TURN_${String(index).padStart(2, "0")}`;
      const assistantText =
        index === 0
          ? "[Fact: the synthetic items request returned HTTP 200.] [Concluded: the page parameter was recorded.]\n[Intent: identify configuration used by the site.]\nGET /v1/archive"
          : `Synthetic historical reply ${String(index).padStart(2, "0")}.`;
      insertMessage(database, {
        id: userId,
        timeCreated: at,
        timeUpdated: at,
        data: {
          agent: "zcode-agent",
          content: userText,
          model: {
            modelID: "execution-mindmap-fixture",
            providerID: "local-fixture",
          },
          role: "user",
          time: { created: at },
        },
      });
      insertPart(database, {
        id: `part_execution_mindmap_user_${index}`,
        messageId: userId,
        timestamp: at,
        data: { text: userText, time: { end: at, start: at }, type: "text" },
      });
      const assistantAt = at + 300;
      insertMessage(database, {
        id: assistantId,
        timeCreated: assistantAt,
        timeUpdated: assistantAt + 200,
        data: {
          content: assistantText,
          cost: 0,
          finish: "stop",
          mode: "build",
          modelID: "execution-mindmap-fixture",
          parentID: userId,
          path: { cwd: workspacePath, root: workspacePath },
          providerID: "local-fixture",
          role: "assistant",
          time: { completed: assistantAt + 200, created: assistantAt },
          tokens: {
            cache: { read: 0, write: 0 },
            input: 0,
            output: 0,
            reasoning: 0,
          },
        },
      });
      insertPart(database, {
        id: `part_execution_mindmap_assistant_${index}`,
        messageId: assistantId,
        timestamp: assistantAt,
        data: {
          text: assistantText,
          time: { end: assistantAt + 200, start: assistantAt },
          type: "text",
        },
      });
      if (index === 0) {
        const toolAt = assistantAt + 100;
        insertPart(database, {
          id: "part_execution_mindmap_web_fetch",
          messageId: assistantId,
          timestamp: toolAt,
          data: {
            callID: "call_execution_mindmap_web_fetch",
            state: {
              input: { url: TARGET_URL },
              output: JSON.stringify({ statusCode: 200 }),
              status: "completed",
              time: { end: toolAt + 50, start: toolAt },
              title: "WebFetch",
            },
            time: { end: toolAt + 50, start: toolAt },
            tool: "WebFetch",
            type: "tool",
          },
        });
        insertPart(database, {
          id: "part_execution_mindmap_runtime_config",
          messageId: assistantId,
          timestamp: toolAt + 100,
          data: {
            callID: "call_execution_mindmap_runtime_config",
            state: {
              input: { url: INTEL_SCRIPT_URL },
              output:
                `window.RUNTIME_CONFIG = { API_BASE_URL: "https://api.example.test/v1", ` +
                `VITE_API_KEY: "${INTEL_SECRET_VALUE}" };`,
              status: "completed",
              time: { end: toolAt + 150, start: toolAt + 100 },
              title: "WebFetch",
            },
            time: { end: toolAt + 150, start: toolAt + 100 },
            tool: "WebFetch",
            type: "tool",
          },
        });
      }
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  } finally {
    database.close();
  }

  seedProviderReadinessTaskIndexFixture(
    { e2eHomeDir: homeDir, workspacePath },
    { createdAt, completedAt },
    {
      assistantInputTokens: 0,
      assistantOutputTokens: 0,
      assistantText:
        "[Fact: the synthetic items request returned HTTP 200.] [Concluded: the page parameter was recorded.]",
      modelId: "execution-mindmap-fixture",
      runtimeProviderId: "local-fixture",
      sessionId: SESSION_ID,
      taskProviderId: "glm",
      title,
      userText: INITIAL_USER_TEXT,
    },
  );
}

async function ensureMindmapSidePaneExpanded() {
  const addTab = await $("[data-side-pane-add-tab-trigger]");
  if (await addTab.isDisplayed()) return;
  const toggle = await $(
    `[data-testid="${TID_WORKSPACE_HEADER}"] [data-testid="${TID_SIDE_PANE_TOGGLE}"]`,
  );
  await toggle.waitForClickable({ timeout: 10_000 });
  await toggle.click();
  await addTab.waitForDisplayed({ timeout: 10_000 });
}

async function openSidePaneLauncher() {
  const filesItem = $('[data-state="active"] [data-side-pane-open-tab-item="files"]');
  if (await filesItem.isDisplayed()) return;

  const addTab = await $("[data-side-pane-add-tab-trigger]");
  await addTab.waitForClickable({ timeout: 10_000 });
  await addTab.click();
  await filesItem.waitForDisplayed({ timeout: 10_000 });
}

describe("V4 Execution mind map E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("opens from the status capsule and exercises local history and canvas controls", async function () {
    this.timeout(120_000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
    const paths = getE2EAppDataPaths();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => seedExecutionMindmapHistory(paths.homeDir, DEFAULT_WORKSPACE),
    });

    await selectV4TaskById(SESSION_ID, 30_000);
    await startNewV4Draft();
    expect(await $(MINDMAP_CAPSULE_SELECTOR).isExisting()).toBe(false);
    await ensureMindmapSidePaneExpanded();
    await openSidePaneLauncher();
    expect(await $('[data-side-pane-open-tab-item="execution-mindmap"]').isExisting()).toBe(false);

    await selectV4TaskById(SESSION_ID, 30_000);
    await ensureMindmapSidePaneExpanded();
    const goalCapsule = $('[data-testid="composer-status-row"] [data-status-capsule="goal"]');
    await goalCapsule.waitForDisplayed({ timeout: 10_000 });
    await openSidePaneLauncher();
    await $('[data-state="active"] [data-side-pane-open-tab-item="files"]').waitForDisplayed();
    await $('[data-state="active"] [data-side-pane-open-tab-item="terminal"]').waitForDisplayed();
    expect(
      await $(
        '[data-state="active"] [data-side-pane-open-tab-item="execution-mindmap"]',
      ).isExisting(),
    ).toBe(false);

    const mindmapCapsule = $(MINDMAP_CAPSULE_SELECTOR);
    await mindmapCapsule.waitForClickable({ timeout: 10_000 });
    expect(await mindmapCapsule.getAttribute("data-testid")).toBe(
      "status-capsule-execution-mindmap",
    );
    await mindmapCapsule.click();
    await browser.waitUntil(
      async () => (await mindmapCapsule.getAttribute("aria-pressed")) === "true",
      { timeout: 5_000, timeoutMsg: "打开导图后胶囊没有显示按下状态" },
    );

    const pane = $('[data-testid="execution-mindmap"]');
    await pane.waitForDisplayed({ timeout: 15_000 });
    expect(await pane.getAttribute("aria-label")).toMatch(/^(Execution mind map|执行思维导图)$/);
    const canvas = '[data-testid="execution-mindmap-canvas"]';
    const rootSelector = `${canvas} [data-node-id="root"]`;
    const sectionIds = ["domains", "intel", "intents", "facts"];
    const sectionSelectors = sectionIds.map((id) => `${canvas} [data-node-id="${id}"]`);
    const domainNodeSelector = `${canvas} [data-node-id="${DOMAIN_NODE_ID}"]`;
    const domainDisclosureSelector = `${domainNodeSelector} + button[aria-expanded]`;
    const testedEndpointSelector = `${canvas} [data-node-id="${TESTED_ENDPOINT_NODE_ID}"]`;
    const untestedEndpointSelector = `${canvas} [data-node-id="${UNTESTED_ENDPOINT_NODE_ID}"]`;
    const assertRootCards = async () => {
      await $(rootSelector).waitForDisplayed({ timeout: 10_000 });
      for (const selector of sectionSelectors) {
        const section = $(selector);
        await section.waitForDisplayed({ timeout: 10_000 });
        const expanded = await section.getAttribute("aria-expanded");
        expect(expanded === "false" || expanded === null).toBe(true);
      }
    };
    await assertRootCards();
    await browser.waitUntil(async () => (await pane.getAttribute("data-status")) === "live", {
      timeout: 30_000,
      timeoutMsg: "分页读取历史后导图没有进入 live 状态",
    });
    await assertRootCards();

    const domainSection = $(sectionSelectors[0]!);
    await domainSection.click();
    const businessNode = $(`${canvas} [data-node-id="domains/example.test"]`);
    await businessNode.waitForDisplayed({ timeout: 5_000 });
    await businessNode.click();
    const domainNode = $(domainNodeSelector);
    await domainNode.waitForDisplayed({ timeout: 5_000 });
    expect(await domainNode.getAttribute("aria-label")).toBe("api.example.test");
    await $(domainDisclosureSelector).click();
    await $(untestedEndpointSelector).waitForDisplayed({ timeout: 5_000 });
    await $(testedEndpointSelector).waitForDisplayed({ timeout: 5_000 });

    const search = $('[data-testid="execution-mindmap"] input[type="search"]');
    await search.waitForDisplayed();
    await search.setValue(INTEL_HOSTNAME);
    const intelDomainNode = $(`button[aria-label="${INTEL_HOSTNAME}"]`);
    await intelDomainNode.waitForDisplayed({ timeout: 10_000 });
    expect(await intelDomainNode.getAttribute("aria-label")).toBe(INTEL_HOSTNAME);
    await search.click();
    await browser.keys(["Control", "a"]);
    await browser.keys("Backspace");
    await browser.waitUntil(async () => (await search.getValue()) === "", {
      timeout: 5_000,
      timeoutMsg: "键盘清空操作没有清除导图搜索词",
    });
    await domainNode.waitForDisplayed({ timeout: 5_000 });
    expect(await domainSection.getAttribute("aria-expanded")).toBe("true");

    const allFilter = $('[data-testid="execution-mindmap-filter-all"]');
    const gapsFilter = $('[data-testid="execution-mindmap-filter-gaps"]');
    const coveredFilter = $('[data-testid="execution-mindmap-filter-covered"]');
    const stats = $('[data-testid="execution-mindmap-stats"]');
    const allStats = await stats.getText();
    const intelStat = stats.$('[data-stat="intel"] dd');
    expect(await intelStat.getText()).toBe("1");
    expect(await allFilter.getAttribute("aria-pressed")).toBe("true");

    await gapsFilter.click();
    await browser.waitUntil(
      async () => (await gapsFilter.getAttribute("aria-pressed")) === "true",
      {
        timeout: 5_000,
        timeoutMsg: "缺口筛选没有显示为选中状态",
      },
    );
    await assertRootCards();
    await domainSection.click();
    await businessNode.waitForDisplayed({ timeout: 5_000 });
    await businessNode.click();
    await domainNode.waitForDisplayed({ timeout: 5_000 });
    await $(domainDisclosureSelector).click();
    await $(untestedEndpointSelector).waitForDisplayed({ timeout: 5_000 });
    expect(await $(testedEndpointSelector).isExisting()).toBe(false);
    expect(await stats.getText()).toBe(allStats);

    await coveredFilter.click();
    await browser.waitUntil(
      async () => (await coveredFilter.getAttribute("aria-pressed")) === "true",
      { timeout: 5_000, timeoutMsg: "已覆盖筛选没有显示为选中状态" },
    );
    await assertRootCards();
    await domainSection.click();
    await businessNode.waitForDisplayed({ timeout: 5_000 });
    await businessNode.click();
    await domainNode.waitForDisplayed({ timeout: 5_000 });
    await $(domainDisclosureSelector).click();
    await $(testedEndpointSelector).waitForDisplayed({ timeout: 5_000 });
    expect(await $(untestedEndpointSelector).isExisting()).toBe(false);
    expect(await stats.getText()).toBe(allStats);

    await allFilter.click();
    await browser.waitUntil(async () => (await allFilter.getAttribute("aria-pressed")) === "true", {
      timeout: 5_000,
      timeoutMsg: "全部筛选没有显示为选中状态",
    });
    await assertRootCards();

    await $('[data-testid="execution-mindmap-expand"]').click();
    await $(testedEndpointSelector).waitForDisplayed({ timeout: 5_000 });
    await $(untestedEndpointSelector).waitForDisplayed({ timeout: 5_000 });

    const zoom = $('[data-testid="execution-mindmap-zoom"]');
    await zoom.waitForDisplayed();
    const initialZoom = Number((await zoom.getText()).replace("%", ""));
    await $('[data-testid="execution-mindmap-zoom-in"]').click();
    await browser.waitUntil(
      async () => Number((await zoom.getText()).replace("%", "")) > initialZoom,
      { timeout: 5_000, timeoutMsg: "放大操作没有提高缩放百分比" },
    );
    await $('[data-testid="execution-mindmap-zoom-out"]').click();
    await browser.waitUntil(
      async () => Math.abs(Number((await zoom.getText()).replace("%", "")) - initialZoom) <= 1,
      { timeout: 5_000, timeoutMsg: "缩小操作没有恢复初始缩放百分比" },
    );

    await $('[data-testid="execution-mindmap-collapse"]').click();
    await browser.waitUntil(async () => !(await $(domainNodeSelector).isExisting()), {
      timeout: 5_000,
      timeoutMsg: "折叠操作后域名节点仍然可见",
    });
    await $('[data-testid="execution-mindmap-expand"]').click();
    await domainNode.waitForDisplayed({ timeout: 5_000 });
    await domainNode.click();
    const details = $('[data-testid="execution-mindmap-details"]');
    await details.waitForDisplayed({ timeout: 5_000 });
    const detailsText = await details.getText();
    expect(detailsText).toContain("api.example.test");
    expect(detailsText).toContain("/v1/items");
    expect(detailsText).toContain("GET");
    expect(detailsText).toContain("page");

    await $('[data-testid="execution-mindmap-details"] button').click();
    const intelDetailsDomain = $(`button[aria-label="${INTEL_HOSTNAME}"]`);
    await intelDetailsDomain.waitForDisplayed({ timeout: 5_000 });
    await intelDetailsDomain.click();
    const intelDetails = $('[data-testid="mindmap-intel-details"]');
    await intelDetails.waitForDisplayed({ timeout: 5_000 });
    const intelDetailsText = await intelDetails.getText();
    expect(intelDetailsText).toContain("/runtime-config.js");
    expect(intelDetailsText).toContain("tenant");
    expect(intelDetailsText).toContain("API_BASE_URL");
    expect(intelDetailsText).toContain("VITE_API_KEY");
    expect(intelDetailsText).not.toContain(INTEL_SECRET_VALUE);
    expect(await intelDetails.$("table").isExisting()).toBe(false);
    for (const coverageMarker of [
      "HTTP ✓",
      "HTTP ✗",
      "Fuzz ✓",
      "Fuzz ✗",
      "API ✓",
      "API ✗",
      "GET /v1/items",
      "GET /v1/archive",
    ]) {
      expect(intelDetailsText).not.toContain(coverageMarker);
    }

    await mindmapCapsule.click();
    await pane.waitForDisplayed({ reverse: true, timeout: 10_000 });
    await browser.waitUntil(
      async () => (await mindmapCapsule.getAttribute("aria-pressed")) === "false",
      { timeout: 5_000, timeoutMsg: "关闭导图后胶囊仍显示按下状态" },
    );
    await mindmapCapsule.click();
    await pane.waitForDisplayed({ timeout: 15_000 });
    await browser.waitUntil(
      async () => (await mindmapCapsule.getAttribute("aria-pressed")) === "true",
      { timeout: 5_000, timeoutMsg: "重新打开导图后胶囊没有显示按下状态" },
    );
    await browser.waitUntil(async () => (await pane.getAttribute("data-status")) === "live", {
      timeout: 30_000,
      timeoutMsg: "重新打开后导图没有进入 live 状态",
    });
    await $(rootSelector).waitForDisplayed({ timeout: 10_000 });
    for (const selector of sectionSelectors) {
      await $(selector).waitForDisplayed({ timeout: 10_000 });
    }
  });
});
