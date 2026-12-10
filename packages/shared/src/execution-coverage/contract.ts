export type {
  ArtifactSourceKind,
  CoverageArtifact,
  CoverageToolCall,
  LocalArtifactCoverage,
  DomainCoverage,
  EndpointCoverage,
  EndpointTestRecord,
  ExecutionCoverage,
  ExecutionCoverageInput,
} from "./types.js";
export { analyzeExecutionCoverage, isExecutionCoverageRequest } from "./analysis.js";
export { recordedBashOutput } from "./requests.js";
export {
  reviewTargets as executionCoverageTargets,
  goalCoverageTargets,
  isExecutionCoverageGoal,
  redactCoverageNote,
  displayCoverageUrl,
} from "./assets.js";
