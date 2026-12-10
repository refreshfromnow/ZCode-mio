import { redactCoverageNote } from "./assets.js";
import { record } from "./requests.js";
import type {
  DomainCoverage,
  ExecutionCoverage,
  ExecutionCoverageInput,
  LocalArtifactCoverage,
} from "./types.js";

export function reviewNotes(
  input: ExecutionCoverageInput,
  domains: readonly DomainCoverage[] = [],
  includeLocalDetails = false,
): Pick<ExecutionCoverage, "facts" | "openIntents"> {
  const facts = new Set<string>();
  const intents = new Set<string>();
  const read = (text: string): void => {
    for (const match of text.matchAll(/\[(Intent|Concluded|Fact):\s*([^\]\r\n]+)\]/gi)) {
      const value = match[2]!.trim().replace(/\s+/g, " ");
      if (!value || /^<.*>$/.test(value)) continue;
      switch (match[1]!.toLowerCase()) {
        case "intent":
          intents.add(value);
          break;
        case "concluded":
          intents.delete(value);
          break;
        case "fact":
          facts.add(value);
          break;
      }
    }
  };
  if (input.memoryText) read(input.memoryText);
  for (const message of input.messages ?? []) if (message.role === "assistant") read(message.text);
  const lastWrite =
    input.todos === undefined
      ? input.toolCalls?.findLast(
          (call) => call.toolName === "TodoWrite" && call.status === "completed",
        )
      : undefined;
  const todos = input.todos ?? record(lastWrite?.input)?.todos;
  for (const item of Array.isArray(todos) ? todos : []) {
    const todo = record(item);
    if (
      typeof todo?.content === "string" &&
      (todo.status === "pending" || todo.status === "in_progress")
    ) {
      const content = todo.content.trim();
      if (content) intents.add(content);
    }
  }
  const displayNotes = (values: Set<string>) => [
    ...new Set(
      [...values]
        .map((value) =>
          includeLocalDetails ? value.replace(/\s+/g, " ").trim() : redactCoverageNote(value, domains),
        )
        .filter(Boolean),
    ),
  ];
  return { facts: displayNotes(facts), openIntents: displayNotes(intents) };
}

export function applyExclusions(
  facts: readonly string[],
  domains: DomainCoverage[],
  files: LocalArtifactCoverage[],
): void {
  const excluded = new Set(
    facts.flatMap((fact) => {
      const item = /^(?:skipped\s+|跳过\s*)(.+?)\s*[:：]\s*\S/i.exec(fact)?.[1];
      if (!item) return [];
      return item
        .split(/\s*[,，、]\s*/)
        .map((part) => part.trim())
        .filter(Boolean);
    }),
  );
  if (!excluded.size) return;
  const matches = new Map<string, Set<() => void>>();
  const register = (names: string[], apply: () => void) => {
    for (const name of names) {
      if (!excluded.has(name)) continue;
      const items = matches.get(name) ?? new Set();
      items.add(apply);
      matches.set(name, items);
    }
  };
  function registerItems(
    owner: string,
    endpoints: DomainCoverage["endpoints"],
    artifacts: Pick<LocalArtifactCoverage, "path" | "unreferencedParameters">[],
    web: boolean,
  ) {
    for (const entry of endpoints) {
      const path = entry.path;
      const qualified = web
        ? [owner + path, "https://" + owner + path, "http://" + owner + path]
        : [owner + " " + path];
      const names = [path, ...qualified];
      register(
        names.flatMap((name) => [name, entry.method + " " + name]),
        () => {
          if (!entry.tested) entry.skipped = true;
        },
      );
    }
    for (const artifact of artifacts) {
      for (const name of artifact.unreferencedParameters) {
        register(
          [
            name,
            "parameter " + name,
            artifact.path + " " + name,
            owner + " " + artifact.path + " " + name,
          ],
          () => {
            artifact.unreferencedParameters = artifact.unreferencedParameters.filter(
              (other) => other !== name,
            );
          },
        );
      }
    }
  }
  for (const domain of domains)
    if (domain.role === "target")
      registerItems(domain.hostname, domain.endpoints, domain.scripts, true);
  for (const file of files)
    if (!file.hostname) registerItems(file.path, file.endpoints, [file], false);
  for (const items of matches.values()) if (items.size === 1) for (const apply of items) apply();
  function excludeRouteParameters(
    endpoints: DomainCoverage["endpoints"],
    artifacts: { unreferencedParameters: string[] }[],
  ) {
    const excludedNames = new Set(
      endpoints.filter((route) => route.skipped).flatMap((route) => route.parameters),
    );
    if (!excludedNames.size) return;
    for (const route of endpoints)
      if (!route.skipped) for (const name of route.parameters) excludedNames.delete(name);
    for (const asset of artifacts)
      asset.unreferencedParameters = asset.unreferencedParameters.filter(
        (name) => !excludedNames.has(name),
      );
  }
  for (const domain of domains) excludeRouteParameters(domain.endpoints, domain.scripts);
  for (const file of files) if (!file.hostname) excludeRouteParameters(file.endpoints, [file]);
}
