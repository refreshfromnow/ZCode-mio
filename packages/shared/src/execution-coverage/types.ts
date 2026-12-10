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
  /** Retain plaintext local display details (commands, URLs, config values, notes) for the local UI. */
  includeLocalDetails?: boolean;
}

export type ArtifactSourceKind = "js" | "chunk" | "api-doc" | "decompiled";

export interface EndpointTestRecord {
  tool: string;
  method: string;
  url: string;
  command?: string;
  body?: string;
  status?: number;
  error?: string;
  completed: boolean;
  responsePreview?: string;
}

export interface EndpointCoverage {
  method: string;
  path: string;
  parameters: string[];
  tested: boolean;
  sources?: ArtifactSourceKind[];
  skipped?: boolean;
  attempts?: EndpointTestRecord[];
}

export interface CoverageArtifact {
  path: string;
  kind?: ArtifactSourceKind;
  parameters: string[];
  unreferencedParameters: string[];
  /** Configuration key names observed in this artifact. */
  intelClues?: string[];
}

export interface LocalArtifactCoverage {
  path: string;
  kind: ArtifactSourceKind;
  hostname?: string;
  parameters: string[];
  unreferencedParameters: string[];
  configKeys: string[];
  endpoints: EndpointCoverage[];
}

export interface DomainCoverage {
  hostname: string;
  /** Older reports without a role describe coverage targets. */
  role?: "target" | "intel";
  endpoints: EndpointCoverage[];
  scripts: CoverageArtifact[];
  covered: boolean;
}

export interface ExecutionCoverage {
  targetHostnames?: string[];
  localArtifacts?: LocalArtifactCoverage[];
  businessLines: { rootDomain: string; domains: DomainCoverage[] }[];
  openIntents: string[];
  facts: string[];
  hasGaps: boolean;
}
