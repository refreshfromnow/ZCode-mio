import type { BusinessModelingSessionState } from "@zcode/shared/business-modeling";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

export function formatBusinessModelingProgress(
  state:
    | Pick<BusinessModelingSessionState, "active" | "pathCount" | "operationCount" | "apiCount">
    | null
    | undefined,
  formatMessage: IntlInstance["formatMessage"],
): string | undefined {
  if (!state?.active) return undefined;

  // 接口文档与源码映射独立提交，分别显示已有的数量。
  const parts = [formatMessage({ id: "businessModeling.status.modeling" })];
  if (state.pathCount > 0) {
    parts.push(
      formatMessage({ id: "businessModeling.progress.paths" }, { paths: state.pathCount }),
    );
  } else if (state.operationCount > 0) {
    parts.push(
      formatMessage(
        { id: "businessModeling.progress.operations" },
        { operations: state.operationCount },
      ),
    );
  }
  if (state.apiCount > 0) {
    parts.push(
      formatMessage({ id: "businessModeling.progress.mappings" }, { apis: state.apiCount }),
    );
  }
  return parts.join(" · ");
}
