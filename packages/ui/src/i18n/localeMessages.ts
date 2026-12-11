import type { Locale } from "@zcode/shared";
import {
  businessModelingEnUS,
  businessModelingJaJP,
  businessModelingKoKR,
  businessModelingRuRU,
  businessModelingZhCN,
} from "../business-modeling/contract.js";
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

const englishMessages = { ...enUS, ...mindmapEnUS, ...businessModelingEnUS };

/** IntlProvider 与 ErrorBoundary 共用的文案。日、俄、韩语缺少的条目使用英文。 */
export const LOCALE_MESSAGES: Record<Locale, Record<string, string>> = {
  "zh-CN": { ...zhCN, ...mindmapZhCN, ...businessModelingZhCN },
  "en-US": englishMessages,
  "ja-JP": { ...englishMessages, ...jaJP, ...mindmapJaJP, ...businessModelingJaJP },
  "ru-RU": { ...englishMessages, ...ruRU, ...mindmapRuRU, ...businessModelingRuRU },
  "ko-KR": { ...englishMessages, ...koKR, ...mindmapKoKR, ...businessModelingKoKR },
};
