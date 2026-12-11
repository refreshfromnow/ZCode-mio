interface AbsolutePath {
  root: string;
  parts: string[];
  windows: boolean;
}

function absolutePath(value: string): AbsolutePath | undefined {
  const drive = /^([a-z]:)\/(.*)$/i.exec(value);
  if (drive?.[1] && drive[2] !== undefined) {
    return { root: drive[1], parts: drive[2].split("/"), windows: true };
  }
  const unc = /^\/\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(value);
  if (unc)
    return { root: `//${unc[1]}/${unc[2]}`, parts: (unc[3] ?? "").split("/"), windows: true };
  if (value.startsWith("/")) return { root: "/", parts: value.split("/"), windows: false };
  return undefined;
}

function pathParts(parts: readonly string[], windows: boolean): string[] | undefined {
  const result: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!result.length) return undefined;
      result.pop();
      continue;
    }
    if (windows && /[:<>"|?*]|[ .]$/.test(part)) return undefined;
    result.push(part);
  }
  return result;
}

export function normalizeWorkspaceRelativePath(
  value: string,
  workspaceRoot: string,
  kind: "file" | "scope" = "file",
): string | undefined {
  const file = value.trim().replaceAll("\\", "/");
  if (!file || /\p{Cc}/u.test(file) || /^[a-z]:(?!\/)/i.test(file)) return undefined;
  if (kind === "file" && /(?:\/|(?:^|\/)\.{1,2})$/.test(file)) return undefined;
  const root = absolutePath(workspaceRoot.replaceAll("\\", "/"));
  const absolute = absolutePath(file);
  let relativeParts = file.split("/");
  if (absolute) {
    const compare = (segment: string) => (absolute.windows ? segment.toLowerCase() : segment);
    if (
      !root ||
      root.windows !== absolute.windows ||
      compare(absolute.root) !== compare(root.root)
    ) {
      return undefined;
    }
    const prefix = pathParts(root.parts, root.windows);
    const parts = absolute.parts.filter((part) => part && part !== ".");
    if (!prefix || prefix.some((part, index) => compare(part) !== compare(parts[index] ?? ""))) {
      return undefined;
    }
    relativeParts = parts.slice(prefix.length);
  }
  const relative = pathParts(relativeParts, root?.windows ?? false)?.join("/");
  return relative || (relative === "" && kind === "scope" ? "." : undefined);
}

const BARE_HOST =
  /^(?:localhost|\[[a-f\d:]+\]|(?:[\p{L}\d-]+\.)+[\p{L}\d-]+)(?::\d+)?(?:\/[^\s]*)?$/iu;
const HTTP_SCHEME = /^https?:\/\//i;

export function normalizeBusinessTarget(raw: string): string {
  const value = raw.trim();
  const hasScheme = HTTP_SCHEME.test(value);
  if (!hasScheme && !BARE_HOST.test(value)) return value.replaceAll(/\s+/g, " ");
  try {
    const url = new URL(hasScheme ? value : `https://${value}`);
    const path = url.pathname.replace(/\/+$/, "");
    return `${hasScheme ? `${url.protocol}//` : ""}${url.host}${path}`;
  } catch {
    return "";
  }
}

export function sameBusinessTarget(left: string, right: string): boolean {
  const first = normalizeBusinessTarget(left);
  const second = normalizeBusinessTarget(right);
  if (!first || !second) return false;
  if (first === second) return true;
  const firstHasScheme = HTTP_SCHEME.test(first);
  if (firstHasScheme === HTTP_SCHEME.test(second)) return false;
  const explicit = firstHasScheme ? first : second;
  const bare = firstHasScheme ? second : first;
  return BARE_HOST.test(bare) && explicit.replace(HTTP_SCHEME, "") === bare;
}

/** 目标范围相同或其中一项为空时，优先保留显式协议。 */
export function preferExplicitBusinessTarget(boundTarget: string, target: string): string {
  if (!HTTP_SCHEME.test(boundTarget) && HTTP_SCHEME.test(target)) return target;
  return boundTarget || target;
}

export function scopeFromHint(scopeHint: string | undefined, workspaceRoot: string) {
  const hint = scopeHint?.trim();
  if (!hint) return {};
  if (HTTP_SCHEME.test(hint) || BARE_HOST.test(hint)) {
    const target = normalizeBusinessTarget(hint);
    return target ? { target } : {};
  }
  const source = normalizeWorkspaceRelativePath(hint, workspaceRoot, "scope");
  return source ? { source } : {};
}
