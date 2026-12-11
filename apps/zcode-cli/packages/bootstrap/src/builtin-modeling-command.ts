export const BUILTIN_MODELING_COMMAND_NAME = "modeling";

export type BuiltinModelingCommand = { kind: "start"; scopeHint?: string } | { kind: "end" };

export function resolveBuiltinModelingCommand(input: string): BuiltinModelingCommand | undefined {
  const match = /^\/modeling(?:\s+([\s\S]+))?$/i.exec(input.trim());
  if (!match) return undefined;
  const scopeHint = match[1]?.trim();
  return scopeHint?.toLowerCase() === "end" ? { kind: "end" } : { kind: "start", scopeHint };
}

export function modelingCommandPrompt(scopeHint?: string): string {
  return scopeHint
    ? `/${BUILTIN_MODELING_COMMAND_NAME} ${scopeHint}`
    : `/${BUILTIN_MODELING_COMMAND_NAME}`;
}
