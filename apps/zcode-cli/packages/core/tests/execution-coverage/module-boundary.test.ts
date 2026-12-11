import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

interface PolicyModule {
  id: string;
  roots?: string[];
  requires?: string[];
}

const policy = parse(
  readFileSync(new URL("../../../../../../architecture-policy.yaml", import.meta.url), "utf8"),
) as { modules: PolicyModule[] };

function moduleById(id: string): PolicyModule {
  const module = policy.modules.find((entry) => entry.id === id);
  if (!module) throw new Error(`Missing architecture module ${id}`);
  return module;
}

describe("execution coverage architecture boundaries", () => {
  it("keeps the shared analyzer module limited to its own root with no dependencies", () => {
    const shared = moduleById("execution-coverage");
    expect(shared.roots).toEqual(["packages/shared/src/execution-coverage"]);
    expect(shared.requires).toEqual([]);
  });

  it("registers the CLI runtime, protocol preference handler, and tests in the CLI module", () => {
    const cli = moduleById("cli-execution-coverage");
    expect(cli.roots).toEqual(
      expect.arrayContaining([
        "apps/zcode-cli/packages/core/src/runtime/execution-coverage",
        "apps/zcode-cli/packages/core/tests/execution-coverage",
        "apps/zcode-cli/packages/bootstrap/src/zcode-protocol/execution-mindmap-preferences.ts",
      ]),
    );
    expect(cli.requires?.slice().sort()).toEqual(
      ["execution-coverage", "provider-tool-rounds", "shared", "zcode-cli"],
    );
  });
});
