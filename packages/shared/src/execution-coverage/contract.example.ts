import {
  analyzeExecutionCoverage,
  goalCoverageTargets,
  isExecutionCoverageGoal,
  recordedBashOutput,
} from "./contract.js";

const goalObjective = "Review API coverage for https://api.example.test";
export const recordedTargetHosts = goalCoverageTargets(goalObjective).map((url) => url.hostname);
export const reviewSessionRecords = isExecutionCoverageGoal("Review the site's API coverage");
export const completedBashOutput = recordedBashOutput("ok", {
  execution: { status: "completed", exitCode: 0, interrupted: false },
});

export const recordedApiReview = analyzeExecutionCoverage({
  request: "",
  goalObjective,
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

export const historicalApiReport = analyzeExecutionCoverage(
  {
    request: goalObjective,
    toolCalls: [
      {
        toolCallId: "document-response",
        toolName: "WebFetch",
        input: { url: "https://api.example.test/openapi.json" },
        output: { status: 404 },
        status: "completed",
      },
    ],
  },
  "transcript",
);
