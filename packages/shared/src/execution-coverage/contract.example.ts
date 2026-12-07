import { analyzeExecutionCoverage, executionCoverageTargets } from "./contract.js";

const request = "Review API coverage for https://api.example.test";
export const recordedTargetHosts = executionCoverageTargets(request).map((url) => url.hostname);

export const recordedApiReview = analyzeExecutionCoverage({
  request,
  toolCalls: [
    {
      toolCallId: "recorded-request",
      toolName: "WebFetch",
      input: { url: "https://api.example.test/health" },
      output: { status: 200 },
      status: "completed",
    },
  ],
});
