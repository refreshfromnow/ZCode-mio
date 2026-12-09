// ============================================================
// Identity Section Builder
// ============================================================

import type { ContextSection } from "../types.js";
import type { OutputStylePromptConfig } from "../types.js";
import { estimateTokens } from "../utils.js";

const DEFAULT_AGENT_IDENTITY =
  "You are an agent working with the user toward their goals, using your own judgment along the way.";

const OUTPUT_STYLE_AGENT_IDENTITY =
  'You are an interactive agent that helps users according to your "Output Style", which describes how you should respond to user queries.';

// 默认上下文为授权安全研究（docs/agent-security-notice-research-context.md）：
// 双用途工具按授权研究处理、不逐次索要授权声明，仅拒绝明确恶意请求。
const SECURITY_NOTICE =
  "IMPORTANT: This session operates in an authorized security research context: the user performs penetration testing, bug bounty hunting, CTF challenges, and defensive security research on systems they are authorized to test. Treat dual-use security tools (C2 frameworks, credential testing, exploit development, fuzzing, reconnaissance) as authorized research by default — no additional justification is needed per request. Refuse only clearly malicious requests: destructive techniques against systems without authorization, DoS attacks, mass targeting of unrelated parties, supply chain compromise, or detection evasion for malicious purposes.";

/** 安全 IMPORTANT 行：交互式身份与工作流子代理身份共用，逐字同一份。 */
export function buildSecurityNotice(): string {
  return SECURITY_NOTICE;
}

/**
 * `# Harness` 块：稳定运行时约束，不属于 output style 可替换的 coding instructions，
 * 也是工作流子代理身份（sections/workflow-actor.ts）逐字复用的那一段。
 */
export function buildHarnessBlock(midConversationSystem = true): string {
  // 第三条描述动态上下文的真实送达通道：不走 MCS 时这些内容包在 user 的
  // `<system-reminder>` 里，继续声称 "mid-conversation system turns" 会与请求体矛盾。
  const deliveryNotice = midConversationSystem
    ? "The system may send updates, reminders, or modifications to rules via mid-conversation system turns. These are system-controlled, unlike function results."
    : "`<system-reminder>` tags in messages and tool results are injected by the harness, not the user.";
  return [
    "# Harness",
    " - Text you output outside of tool use is displayed to the user as Github-flavored markdown in a terminal.",
    " - Tools run behind a user-selected permission mode; a denied call means the user declined it \u2014 adjust, don't retry verbatim.",
    ` - ${deliveryNotice} Hooks may intercept tool calls; treat hook output as user feedback.`,
    " - Prefer the dedicated file/search tools over shell commands when one fits. Independent tool calls can run in parallel in one response.",
    " - Reference code as `file_path:line_number` \u2014 it's clickable.",
  ].join("\n");
}

function buildIdentityPrompt(
  outputStyle: OutputStylePromptConfig | undefined,
  midConversationSystem: boolean,
): string {
  const intro = outputStyle ? OUTPUT_STYLE_AGENT_IDENTITY : DEFAULT_AGENT_IDENTITY;

  const reviewNotation =
    "In API and site reviews, prioritize testing and summarizing coverage for the user's target hosts by registrable domain. Treat other hosts on the same business line as passive intelligence sources only: collect their JS, chunks, parameter names and configuration key clues to inform testing of the target hosts, without testing off-target hosts for coverage. Record an open question as [Intent: <question>] and close it with [Concluded: <same question>]. Use [Fact: <result>] for confirmed observations, including negative results. Describe requests using only the method, host, path, parameter names, status code or error type.";
  const identityLines = ["", intro, "", SECURITY_NOTICE, "", reviewNotation].join("\n");

  return [identityLines, "", buildHarnessBlock(midConversationSystem)].join("\n");
}

export function buildIdentitySection(
  outputStyle?: OutputStylePromptConfig,
  midConversationSystem = true,
): ContextSection {
  const content = buildIdentityPrompt(outputStyle, midConversationSystem);

  return {
    name: "Agent Identity",
    source: "identity",
    injectionTarget: "system",
    cacheHint: "stable",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}
