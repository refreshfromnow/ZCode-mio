import { createMessageId, type TraceContext, type TurnInputIntentMetadata } from "@zcode/contracts";
import { buildModelingEndMessage } from "@zcode/shared/business-modeling";
import type { AgentRuntimeInternal } from "../internal.js";
import { emitControlOnlyUserTurn } from "../methods/control-only-turn.js";
import type { TurnResult } from "../types.js";

export async function executeBusinessModelingEndCommand(
  runtime: AgentRuntimeInternal,
  input: string,
  options: { inputId?: string; intent?: TurnInputIntentMetadata; traceContext?: TraceContext },
): Promise<TurnResult> {
  const modeling = runtime.businessModeling;
  if (!modeling?.enabled) throw new Error("业务建模已禁用。");
  const result = await modeling.disarmBusinessModeling("manual");
  const response = result.ended
    ? buildModelingEndMessage({ status: "manual" }, result.record)
    : "当前会话没有正在进行的业务建模。";
  const traceContext = options.traceContext ?? runtime.rootTraceContext;
  const messageId = createMessageId();
  const turn = await emitControlOnlyUserTurn.call(runtime, {
    messageId,
    titleInput: input,
    historyText: input,
    turnInput: input,
    traceContext,
    inputId: options.inputId,
    intent: options.intent,
    response,
    persistMessage: () =>
      runtime.persistUserPrompt(messageId, input, undefined, traceContext, {
        intent: options.intent,
        sessionInputId: options.intent?.queueItemId,
        executionKind: "controlOnly",
      }),
  });
  return {
    ...turn,
    response,
    traceId: traceContext.traceId,
    projection: await runtime.getProjection(),
  };
}
