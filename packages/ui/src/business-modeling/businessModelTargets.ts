import {
  preferExplicitBusinessTarget,
  sameBusinessTarget,
  type BusinessModelSummary,
} from "@zcode/shared/business-modeling";

export function getBusinessModelTargets(
  records: readonly Pick<BusinessModelSummary, "target">[],
): string[] {
  const targets: string[] = [];
  const candidates = new Set(records.map((record) => record.target.trim()).filter(Boolean));
  for (const candidate of candidates) {
    const index = targets.findIndex((target) => sameBusinessTarget(target, candidate));
    const match = targets[index];
    if (match === undefined) {
      targets.push(candidate);
    } else {
      targets[index] = preferExplicitBusinessTarget(match, candidate);
    }
  }
  return targets.sort();
}
