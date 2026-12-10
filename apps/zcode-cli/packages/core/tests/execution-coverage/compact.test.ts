import { describe, expect, it } from "vitest";
import { buildCompactPrompt } from "../../src/compact/index.js";

const assessmentTerms = [
  /business line/i,
  /route/i,
  /JavaScript|JS/i,
  /API document or decompiled sources/i,
  /local artifact path/i,
  /parameter/i,
  /configuration key names/i,
  /observed in a completed request, skipped with a reason, or remains open/i,
  /sibling-host material separate as passive intelligence/i,
  /remains open/i,
  /\[Fact:/,
  /\[Intent:/,
  /\[Concluded:/,
  /Omit credentials, query values and body values/i,
];

describe("buildCompactPrompt execution coverage preservation", () => {
  it.each([
    ["default prompt", undefined],
    ["custom prompt", "Keep the recorded site review details for the next session."],
  ] as const)(
    "preserves requested assets, sources, results, and skip reasons in the %s",
    (_label, custom) => {
      const prompt = buildCompactPrompt(custom);

      for (const term of assessmentTerms) {
        expect(prompt).toMatch(term);
      }
      expect(prompt).not.toMatch(
        /recorded HTTP connectivity, route parameter boundary and OpenAPI document checks/i,
      );
      expect(prompt).not.toMatch(/single-parameter boundary fuzz pairs/i);

      expect(prompt).toMatch(/each|every|individual|separately|one by one/i);
      if (custom) expect(prompt).toContain(custom);
    },
  );
});
