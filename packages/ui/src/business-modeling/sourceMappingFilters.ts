import type { ApiSourceMapping } from "@zcode/shared/business-modeling";

export function filterSourceMappings(
  mappings: readonly ApiSourceMapping[],
  {
    search,
    module,
    missingAuthOnly,
  }: { search?: string; module?: string; missingAuthOnly?: boolean },
): ApiSourceMapping[] {
  const needle = search?.trim().toLowerCase();
  return mappings.filter((api) => {
    if ((module && api.module !== module) || (missingAuthOnly && api.authChecks.length > 0))
      return false;
    return (
      !needle ||
      [
        `${api.method} ${api.path}`,
        api.module,
        api.summary,
        api.handler.name,
        api.handler.location.file,
        api.notes,
        ...api.callChain.flatMap((step) => [step.name, step.location.file, step.note]),
        ...api.dataAccess.flatMap((step) => [step.table, step.via, ...(step.columns ?? [])]),
        ...api.authChecks.map((check) => check.note),
        ...api.externalCalls.map((call) => call.target),
      ].some((value) => value?.toLowerCase().includes(needle))
    );
  });
}
