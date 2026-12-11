import { useCallback } from "react";
import { normalizeWorkspaceRelativePath, type CodeLocation } from "@zcode/shared/business-modeling";
import { joinFilePath } from "@/lib/path.js";
import type { BusinessModelWorkspace } from "./contract.js";
import { useBusinessModelWorkspace } from "./useWorkspaceBusinessModels.js";
import { useBusinessModelRequest } from "./useBusinessModelRequest.js";

const CONTEXT_LINES = 12;
const MAX_SELECTED_LINES = 240;
const MAX_LINE_LENGTH = 4_096;
const CHUNK_BYTES = 256 * 1024;

export function useCodeLocationPreview(workspace: BusinessModelWorkspace, location: CodeLocation) {
  const { services, target, rpcReady } = useBusinessModelWorkspace(workspace);
  const fileService = services.fileService;
  const { line, endLine, file } = location;
  const open = useCallback(
    async (signal: AbortSignal) => {
      const workspacePath = target?.workspacePath;
      const relative = workspacePath && normalizeWorkspaceRelativePath(file, workspacePath);
      if (!workspacePath || !relative) return { status: "outside" } as const;
      const [root, path] = await Promise.all([
        fileService.resolvePath({ path: workspacePath }),
        fileService.resolvePath({ path: joinFilePath(workspacePath, relative) }),
      ]);
      // 记录写入后链接可能指向不同文件。点击时用实际路径再次核对工作区边界。
      if (!normalizeWorkspaceRelativePath(path, root)) return { status: "outside" } as const;
      signal.throwIfAborted();
      const firstLine = Math.max(1, line - CONTEXT_LINES);
      const lastLine = Math.min(endLine ?? line, line + MAX_SELECTED_LINES - 1) + CONTEXT_LINES;
      const initial = await fileService.readTextFile({ path, length: CHUNK_BYTES });
      if (initial.isBinary) return { status: "binary", path } as const;

      const lines: string[] = [];
      let number = 1;
      let carry = "";
      let truncatedLine = false;
      const append = (text: string, end: boolean) => {
        const parts = (carry + text).split("\n");
        carry = end ? "" : (parts.pop() ?? "").slice(0, MAX_LINE_LENGTH + 1);
        for (const part of parts) {
          if (number > lastLine) break;
          if (number >= firstLine) {
            const content = part.replace(/\r$/, "");
            if (content.length > MAX_LINE_LENGTH) truncatedLine = true;
            lines.push(
              content.length > MAX_LINE_LENGTH ? `${content.slice(0, MAX_LINE_LENGTH)}…` : content,
            );
          }
          number++;
        }
      };
      if (!initial.truncated) {
        append(initial.content, true);
      } else {
        const decoder = new TextDecoder();
        for (let offset = 0; offset < initial.totalBytes && number <= lastLine; ) {
          signal.throwIfAborted();
          const bytes = await fileService.readFileRange({
            path,
            offset,
            length: Math.min(CHUNK_BYTES, initial.totalBytes - offset),
          });
          if (bytes.length === 0) break;
          offset += bytes.length;
          const end = offset >= initial.totalBytes;
          append(decoder.decode(bytes, { stream: !end }), end);
        }
      }
      const clipped = truncatedLine || (endLine ?? line) > line + MAX_SELECTED_LINES - 1;
      return { status: "text", lines, firstLine, clipped, path } as const;
    },
    [endLine, file, fileService, line, target],
  );

  return { result: useBusinessModelRequest(target ? open : null), rpcReady };
}
