import { useId, useState } from "react";
import { FolderOpen, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { toast } from "@/components/ui/toast.js";
import type { BusinessModelingCapsuleBinding } from "./contract.js";
import { useBusinessModelingText } from "./BusinessModelPresentation.js";

export function BusinessModelingCapsuleMenu({
  modeling,
  onOpenRecords,
  isStreaming,
  onClose,
}: BusinessModelingCapsuleBinding & { isStreaming: boolean; onClose?: () => void }) {
  const { t } = useBusinessModelingText();
  const [scopeHint, setScopeHint] = useState("");
  const scopeId = useId();
  const state = modeling.state;
  const busy = modeling.pending;
  const canStart = !busy && (modeling.status === "ready" || modeling.status === "error");
  const statusMessage =
    modeling.status === "unsupported"
      ? "unsupported"
      : modeling.status === "connecting"
        ? "connecting"
        : modeling.status === "loading"
          ? "loading"
          : modeling.status === "error"
            ? "sessionStateError"
            : null;

  const start = async () => {
    try {
      const result = await modeling.start(scopeHint.trim() || undefined);
      if (!result) return;
      if (result.queued) toast(t("queued"));
      setScopeHint("");
      onClose?.();
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t("startError"));
    }
  };
  const end = async () => {
    try {
      await modeling.end();
      onClose?.();
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t("endError"));
    }
  };

  return (
    <div className="space-y-2.5 p-1.5">
      <div className="space-y-1.5">
        <label htmlFor={scopeId} className="text-ui-sm font-medium">
          {t("scope")}
        </label>
        <Input
          id={scopeId}
          value={scopeHint}
          maxLength={2048}
          placeholder={t("scopePlaceholder")}
          disabled={busy || modeling.status === "unsupported"}
          onChange={(event) => setScopeHint(event.currentTarget.value)}
        />
      </div>
      {statusMessage && (
        <div
          className="flex flex-wrap items-center gap-2 text-ui-sm text-foreground-subtle"
          role="status"
        >
          <span>{t(statusMessage)}</span>
          {modeling.status === "error" && (
            <Button type="button" size="sm" variant="ghost" onClick={modeling.refresh}>
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      {isStreaming && (
        <p className="text-ui-sm text-foreground-subtle">
          {t(state?.active ? "busyActions" : "queueHint")}
        </p>
      )}
      <div className="grid gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="justify-start"
          onClick={() => void start()}
          disabled={!canStart}
        >
          <Play className="size-4" aria-hidden="true" />
          {t("start")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="justify-start"
          onClick={() => void end()}
          disabled={busy || !state?.active || isStreaming}
        >
          <Square className="size-3.5" aria-hidden="true" />
          {t("end")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="justify-start"
          onClick={() => onOpenRecords({ scope: "session", id: state?.runId ?? undefined })}
        >
          <FolderOpen className="size-4" aria-hidden="true" />
          {t("viewRecords")}
        </Button>
      </div>
    </div>
  );
}
