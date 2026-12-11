import { ExternalLink } from "lucide-react";
import type { CodeLocation } from "@zcode/shared/business-modeling";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog.js";
import { cn } from "@/components/lib/utils.js";
import type { BusinessModelWorkspace } from "./contract.js";
import { formatModelCodeLocation } from "./codeLocationPresentation.js";
import { useCodeLocationPreview } from "./useCodeLocationPreview.js";
import { useBusinessModelingText } from "./BusinessModelPresentation.js";

export function CodePreviewDrawer({
  workspace,
  location,
  onClose,
  onOpenFileLink,
  focusTarget,
}: {
  workspace: BusinessModelWorkspace;
  location: CodeLocation;
  onClose(): void;
  onOpenFileLink(location: CodeLocation): void;
  focusTarget: HTMLButtonElement | null;
}) {
  const { t } = useBusinessModelingText();
  const { result, rpcReady } = useCodeLocationPreview(workspace, location);
  const preview = result?.status === "ready" ? result.data : null;
  const path = preview && "path" in preview ? preview.path : undefined;
  const label = formatModelCodeLocation(location, "");
  const message = !rpcReady
    ? t("connecting")
    : result?.status === "error" || result?.status === "unsupported"
      ? t("previewError")
      : preview?.status === "outside"
        ? t("outsideWorkspace")
        : preview?.status === "binary"
          ? t("binaryFile")
          : preview?.status === "text"
            ? null
            : t("loading");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-testid="business-model-code-preview"
        className="top-0 right-0 left-auto flex h-dvh w-full max-w-3xl translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-y-0 border-r-0 bg-panel p-0 data-open:slide-in-from-right data-closed:slide-out-to-right"
        onCloseAutoFocus={(event) => {
          if (focusTarget?.isConnected) {
            event.preventDefault();
            focusTarget.focus();
          }
        }}
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 pr-14">
          <div className="min-w-0">
            <DialogTitle>{t("codePreview")}</DialogTitle>
            <DialogDescription className="truncate font-mono text-ui-sm" title={label}>
              {label}
            </DialogDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!path}
            onClick={() => {
              if (!path) return;
              onClose();
              onOpenFileLink({ ...location, file: path });
            }}
          >
            <ExternalLink className="size-4" aria-hidden="true" />
            {t("openInWorkspace")}
          </Button>
        </header>
        {message && (
          <p role="status" className="p-5 text-ui-base text-foreground-subtle">
            {message}
          </p>
        )}
        {preview?.status === "text" && (
          <>
            {preview.clipped && (
              <p className="border-b border-border bg-warning-surface px-4 py-2 text-ui-sm text-warning-surface-foreground">
                {t("previewLimited")}
              </p>
            )}
            {location.line >= preview.firstLine + preview.lines.length && (
              <p className="border-b border-border px-4 py-2 text-ui-sm text-foreground-subtle">
                {t("lineMissing")}
              </p>
            )}
            <div
              className="min-h-0 flex-1 overflow-auto p-3"
              tabIndex={0}
              aria-label={t("codePreview")}
            >
              <div className="w-max min-w-full font-mono text-ui-sm leading-6">
                {preview.lines.map((content, index) => {
                  const line = preview.firstLine + index;
                  const selected =
                    line >= location.line && line <= (location.endLine ?? location.line);
                  return (
                    <div
                      key={line}
                      data-highlighted={selected || undefined}
                      className={cn(
                        "grid grid-cols-[4rem_minmax(0,1fr)]",
                        selected && "bg-accent text-accent-foreground",
                      )}
                    >
                      <span className="select-none border-r border-border pr-3 text-right tabular-nums text-foreground-subtle">
                        {line}
                      </span>
                      <code className="whitespace-pre px-3">{content}</code>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
