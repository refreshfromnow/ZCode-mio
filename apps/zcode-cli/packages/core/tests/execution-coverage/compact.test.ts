import { describe, expect, it } from "vitest";
import { buildCompactPrompt } from "../../src/compact/index.js";

const assessmentTerms = [
  /business line/i,
  /root domain/i,
  /hostname/i,
  /endpoint/i,
  /script/i,
  /HTTP/i,
  /parameter/i,
  /OpenAPI/i,
  /other hosts under the same root domain separately as passive intelligence only/i,
  /excluding their endpoints and checks from coverage targets and off-target test actions/i,
  /unknown|not yet known|unverified|not verified/i,
  /\[Fact:/,
  /\[Intent:/,
  /\[Concluded:/,
];

describe("buildCompactPrompt execution coverage preservation", () => {
  it.each([
    ["default prompt", undefined],
    ["custom prompt", "Keep API and site coverage details for the next session."],
  ] as const)(
    "preserves individual assets, checks, and status markers in the %s",
    (_label, custom) => {
      const prompt = buildCompactPrompt(custom);

      for (const term of assessmentTerms) {
        expect(prompt).toMatch(term);
      }

      expect(prompt).toMatch(/each|every|individual|separately|one by one/i);
      if (custom) expect(prompt).toContain(custom);
    },
  );
});
