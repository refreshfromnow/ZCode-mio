import type { BusinessModelingPageProps } from "./contract.js";

export const workspaceBusinessModelsExample: BusinessModelingPageProps = {
  workspace: { workspacePath: "/workspace/catalog" },
  workspaceName: "Catalog",
  sessionId: "session-1",
  openRequest: { scope: "session" },
  onOpenFileLink: () => {},
};
