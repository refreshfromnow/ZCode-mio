import type { Locale } from "@zcode/shared";
import {
  mindmapEnUS,
  mindmapJaJP,
  mindmapKoKR,
  mindmapRuRU,
  mindmapZhCN,
} from "../execution-mindmap/contract.js";
import zhCN from "./locales/zh-CN.js";
import enUS from "./locales/en-US.js";
import jaJP from "./locales/ja-JP.js";
import ruRU from "./locales/ru-RU.js";
import koKR from "./locales/ko-KR.js";

const englishMessages = { ...enUS, ...mindmapEnUS };

/** IntlProvider 与 ErrorBoundary 共用的文案。日、俄、韩语缺少的条目使用英文。 */
export const LOCALE_MESSAGES: Record<Locale, Record<string, string>> = {
  "zh-CN": { ...zhCN, ...mindmapZhCN },
  "en-US": englishMessages,
  "ja-JP": { ...englishMessages, ...jaJP, ...mindmapJaJP },
  "ru-RU": { ...englishMessages, ...ruRU, ...mindmapRuRU },
  "ko-KR": { ...englishMessages, ...koKR, ...mindmapKoKR },
};
