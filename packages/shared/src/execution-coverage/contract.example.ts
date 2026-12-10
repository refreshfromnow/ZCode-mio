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

export const localInventory = analyzeExecutionCoverage(
  {
    request: "Review the decompiled application",
    toolCalls: [
      {
        toolCallId: "read-service",
        toolName: "Read",
        input: { file_path: "decoded/Service.java" },
        output: '@GET("/catalog") List<Item> catalog(@Query("page") int page);',
        status: "completed",
      },
    ],
  },
  "transcript",
);
