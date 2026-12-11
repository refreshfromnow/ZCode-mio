import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import enUS from "../locales/en-US.js";
import jaJP from "../locales/ja-JP.js";
import koKR from "../locales/ko-KR.js";
import ruRU from "../locales/ru-RU.js";
import zhCN from "../locales/zh-CN.js";

const businessModelingLocales: Record<string, Record<string, string>> = {
  "zh-CN": zhCN,
  "en-US": enUS,
  "ja-JP": jaJP,
  "ko-KR": koKR,
  "ru-RU": ruRU,
};

const applicationLocaleFiles = [
  ["zh-CN", new URL("../../i18n/locales/zh-CN.ts", import.meta.url)],
  ["en-US", new URL("../../i18n/locales/en-US.ts", import.meta.url)],
  ["ja-JP", new URL("../../i18n/locales/ja-JP.ts", import.meta.url)],
  ["ko-KR", new URL("../../i18n/locales/ko-KR.ts", import.meta.url)],
  ["ru-RU", new URL("../../i18n/locales/ru-RU.ts", import.meta.url)],
] as const;

const settingsSearchIndexSource = new URL(
  "../../settings-search/settingsSearchIndex.ts",
  import.meta.url,
);

function readStringMessage(source: string, key: string): string | undefined {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(
    `["']${escapedKey}["']\\s*:\\s*(?:"((?:\\\\.|[^"\\\\])*)"|'((?:\\\\.|[^'\\\\])*)')`,
    "s",
  );
  const match = expression.exec(source);
  return match?.[1] ?? match?.[2];
}

function readSettingsSearchEntry(source: string, id: string): string | undefined {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const entryPattern = new RegExp(`\\{\\s*id:\\s*["']${escapedId}["'][\\s\\S]*?^\\s*\\},`, "m");
  return entryPattern.exec(source)?.[0];
}

function readStringProperty(source: string, property: string): string | undefined {
  const escapedProperty = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const propertyPattern = new RegExp(`^\\s*${escapedProperty}:\\s*["']([^"']+)["']`, "m");
  return propertyPattern.exec(source)?.[1];
}

describe("business modeling translations", () => {
  it("keeps the same non-empty keys in all five module locales", () => {
    const localeEntries = Object.entries(businessModelingLocales);
    const expectedKeys = Object.keys(enUS).sort();
    assert.ok(expectedKeys.length > 0, "business modeling translations must not be empty");

    for (const [locale, messages] of localeEntries) {
      assert.deepEqual(
        Object.keys(messages).sort(),
        expectedKeys,
        `${locale} has a different key set`,
      );
      for (const [key, value] of Object.entries(messages)) {
        assert.equal(typeof value, "string", `${locale} has a non-string value for ${key}`);
        assert.ok(value.trim(), `${locale} has an empty value for ${key}`);
      }
    }
  });

  it("includes the setting and workspace entry in every application locale", () => {
    const requiredKeys = [
      "workspace.openBusinessModeling",
      "settings.businessModeling",
      "settings.businessModelingDescription",
      "settings.businessModelingSaveError",
    ];

    for (const [locale, fileUrl] of applicationLocaleFiles) {
      const source = readFileSync(fileUrl, "utf8");
      for (const key of requiredKeys) {
        const value = readStringMessage(source, key);
        assert.ok(value?.trim(), `${locale} is missing a non-empty ${key} message`);
      }
    }
  });
});

describe("business modeling settings search entry", () => {
  it("places the setting in the agent behavior section", () => {
    const source = readFileSync(settingsSearchIndexSource, "utf8");
    const entry = readSettingsSearchEntry(source, "settings.businessModeling");
    assert.ok(entry, "settings.businessModeling entry must exist in the search index");
    assert.deepEqual(
      {
        id: readStringProperty(entry, "id"),
        section: readStringProperty(entry, "section"),
        description: readStringProperty(entry, "description"),
      },
      {
        id: "settings.businessModeling",
        section: "agentBehavior",
        description: "settings.businessModelingDescription",
      },
    );
  });
});
