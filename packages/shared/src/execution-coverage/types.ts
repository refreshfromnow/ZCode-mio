export interface CoverageToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
  output?: unknown;
  status: "pending" | "running" | "completed" | "error" | "cancelled";
}

export interface ExecutionCoverageInput {
  /** The user request or goal whose scope is being reviewed. */
  request: string;
  goalObjective?: string;
  messages?: readonly { role: "user" | "assistant"; text: string }[];
  toolCalls?: readonly CoverageToolCall[];
  todos?: readonly { content: string; status: string }[];
  memoryText?: string;
}

export interface EndpointCoverage {
  method: string;
  path: string;
  parameters: string[];
  tested: boolean;
}

export interface DomainCoverage {
  hostname: string;
  checks: { http: boolean; parameterBoundary: boolean; openApi: boolean };
  endpoints: EndpointCoverage[];
  scripts: { path: string; parameters: string[]; unreferencedParameters: string[] }[];
  covered: boolean;
}

export interface ExecutionCoverage {
  targetHostnames?: string[];
  businessLines: { rootDomain: string; domains: DomainCoverage[] }[];
  openIntents: string[];
  facts: string[];
  hasGaps: boolean;
}
