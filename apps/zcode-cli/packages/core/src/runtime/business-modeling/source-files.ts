import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { emptyLogic, normalizeSourceSubmission } from "@zcode/shared/business-modeling";
import type { SourceModelSubmitInput } from "@zcode/shared/business-modeling";
import { modelSourceFiles } from "./record-draft.js";

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function inside(root: string, path: string): boolean {
  const local = relative(root, path);
  return local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
}

export async function validateSubmittedSourceFiles(
  input: SourceModelSubmitInput,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const normalized = normalizeSourceSubmission(input, workspaceRoot);
  if ("errors" in normalized) return normalized.errors;
  const files = modelSourceFiles({
    apis: normalized.apis,
    logic: {
      ...emptyLogic(),
      ...Object.fromEntries(
        Object.entries(normalized.patch).filter(([, value]) => value !== undefined),
      ),
    },
  });
  const resolvedRoot = await realpath(workspaceRoot).catch((error: unknown) => {
    if (missing(error)) return undefined;
    throw error;
  });
  if (!resolvedRoot) return [];
  const checked = new Map<string, boolean>();
  async function withinWorkspace(path: string): Promise<boolean> {
    const cached = checked.get(path);
    if (cached !== undefined) return cached;
    const result = await realpath(path).then(
      (actual) => inside(resolvedRoot!, actual),
      (error: unknown) => {
        if (missing(error)) return withinWorkspace(dirname(path));
        throw error;
      },
    );
    checked.set(path, result);
    return result;
  }
  const problems: string[] = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const path = resolve(workspaceRoot, file);
    if (!(await withinWorkspace(path))) {
      problems.push(`${file} 指向工作区外。`);
    } else {
      const stats = await stat(path).catch((error: unknown) => {
        if (missing(error)) return undefined;
        throw error;
      });
      if (stats && !stats.isFile()) problems.push(`${file} 必须指向文件。`);
    }
    if (problems.length === 50) break;
  }
  return problems;
}
