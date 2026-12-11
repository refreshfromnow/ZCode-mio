import {
  BUSINESS_LOGIC_SECTIONS,
  type BusinessModelRecord,
  type CodeLocation,
} from "@zcode/shared/business-modeling";

export function commonCodeLocationRoot(files: readonly string[]): string {
  const directories = files.map((file) => file.replaceAll("\\", "/").split("/").slice(0, -1));
  const first = directories[0] ?? [];
  const mismatch = first.findIndex((segment, index) =>
    directories.some((parts) => parts[index] !== segment),
  );
  return first.slice(0, mismatch === -1 ? first.length : mismatch).join("/");
}

export function formatModelCodeLocation(location: CodeLocation, root: string): string {
  const file = location.file.replaceAll("\\", "/");
  const path = root && file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;
  const end =
    location.endLine !== undefined && location.endLine > location.line
      ? `-${location.endLine}`
      : "";
  return `${path}:${location.line}${end}`;
}

export function businessModelCodeRoot(record: BusinessModelRecord): string {
  return commonCodeLocationRoot([
    ...record.apis.flatMap((api) => [
      api.handler.location.file,
      ...[...api.callChain, ...api.dataAccess, ...api.authChecks, ...api.externalCalls].map(
        ({ location }) => location.file,
      ),
    ]),
    ...BUSINESS_LOGIC_SECTIONS.flatMap((section) =>
      record.logic[section].flatMap(({ locations }) => locations.map(({ file }) => file)),
    ),
    ...record.logic.stateMachines.flatMap(({ transitions }) =>
      transitions.flatMap(({ locations }) => locations.map(({ file }) => file)),
    ),
  ]);
}
