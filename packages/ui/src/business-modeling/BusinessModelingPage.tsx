import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Boxes, RefreshCw } from "lucide-react";
import type { BusinessModelSummary } from "@zcode/shared/business-modeling";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { SettingsBreadcrumbReporter } from "@/settings/SettingsHeaderBreadcrumb.js";
import { BusinessModelList } from "./BusinessModelList.js";
import { BusinessModelDetail } from "./BusinessModelDetail.js";
import { ModelEmpty, useBusinessModelingText } from "./BusinessModelPresentation.js";
import type { BusinessModelingPageProps, BusinessModelWorkspace } from "./contract.js";
import type { BusinessModelLoad } from "./useBusinessModelRequest.js";
import { useWorkspaceBusinessModels } from "./useWorkspaceBusinessModels.js";

function ReadState({
  result,
  rpcReady,
  refresh,
}: {
  result: BusinessModelLoad<unknown> | null;
  rpcReady: boolean;
  refresh(): void;
}) {
  const { t } = useBusinessModelingText();
  const message = !rpcReady
    ? t("connecting")
    : result?.status === "unsupported"
      ? t("unsupported")
      : result?.status === "error"
        ? t("loadError")
        : t("loading");
  return (
    <ModelEmpty>
      <div role="status" className="space-y-2">
        <p>{message}</p>
        {result?.status === "error" && (
          <Button type="button" variant="outline" size="sm" onClick={refresh}>
            {t("retry")}
          </Button>
        )}
      </div>
    </ModelEmpty>
  );
}

type WorkspacePageProps = Omit<BusinessModelingPageProps, "workspace"> & {
  workspace: BusinessModelWorkspace;
};

function WorkspaceModels({
  workspace,
  workspaceName,
  sessionId,
  openRequest,
  onOpenRequestConsumed,
  onBackToChat,
  onOpenFileLink,
}: WorkspacePageProps) {
  const { t, intl } = useBusinessModelingText();
  const [detailId, setDetailId] = useState(openRequest?.id ?? null);
  const [initialScope] = useState(openRequest?.scope);
  const [deleteTarget, setDeleteTarget] = useState<BusinessModelSummary | null>(null);
  const [pending, setPending] = useState(false);
  const actionInFlight = useRef(false);
  const models = useWorkspaceBusinessModels(workspace, detailId);
  const { list, detail, rpcReady, refresh } = models;

  useEffect(() => {
    if (openRequest) onOpenRequestConsumed?.();
  }, [onOpenRequestConsumed, openRequest]);

  const run = async (action: () => Promise<void>, error: string) => {
    if (actionInFlight.current) return false;
    actionInFlight.current = true;
    setPending(true);
    try {
      await action();
      return true;
    } catch (cause) {
      toast(cause instanceof Error && cause.message ? `${error} · ${cause.message}` : error);
      return false;
    } finally {
      actionInFlight.current = false;
      setPending(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    const { id } = deleteTarget;
    if (await run(() => models.remove(id), t("deleteError"))) {
      setDetailId((current) => (current === id ? null : current));
      setDeleteTarget(null);
    }
  };

  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col bg-background"
      data-testid="business-modeling-page"
    >
      <SettingsBreadcrumbReporter
        items={[
          {
            label: workspaceName ?? workspace.workspacePath,
            onSelect: detailId ? () => setDetailId(null) : undefined,
          },
          ...(detail?.status === "ready" ? [{ label: detail.data.record.title }] : []),
        ]}
        onSectionSelect={detailId ? () => setDetailId(null) : onBackToChat}
      />
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-panel px-4 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          {onBackToChat && (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              title={t("backToChat")}
              aria-label={t("backToChat")}
              onClick={onBackToChat}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </Button>
          )}
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card">
            <Boxes className="size-4 text-foreground-subtle" aria-hidden="true" />
          </div>
          <div className="min-w-0 space-y-0.5">
            <h1
              className="truncate text-ui-xl font-semibold"
              title={workspaceName ?? workspace.workspacePath}
            >
              {workspaceName ?? workspace.workspacePath}
            </h1>
            {list?.status === "ready" && (
              <p className="text-ui-sm text-foreground-subtle">
                {t("recordCount", { count: list.data.length })}
              </p>
            )}
          </div>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={refresh} disabled={!rpcReady}>
          <RefreshCw className="size-4" aria-hidden="true" />
          {t("refresh")}
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto w-full max-w-[96rem] px-4 py-4 sm:px-6">
          <div hidden={detailId !== null}>
            {list?.status === "ready" ? (
              <BusinessModelList
                records={list.data}
                sessionId={sessionId}
                initialScope={initialScope}
                pending={pending}
                onOpen={setDetailId}
                onEnd={(id) => void run(() => models.end(id), t("endError"))}
                onDelete={setDeleteTarget}
              />
            ) : (
              <ReadState result={list} rpcReady={rpcReady} refresh={refresh} />
            )}
          </div>
          {detailId &&
            (detail?.status === "ready" ? (
              <BusinessModelDetail
                key={detailId}
                record={detail.data.record}
                events={detail.data.events}
                workspace={workspace}
                pending={pending}
                onBack={() => setDetailId(null)}
                onEnd={() => void run(() => models.end(detailId), t("endError"))}
                onDelete={() => setDeleteTarget(detail.data.record)}
                onExport={(format) =>
                  void run(() => models.exportRecord(detailId, format), t("exportError"))
                }
                onOpenFileLink={onOpenFileLink}
              />
            ) : (
              <div className="space-y-3">
                <Button type="button" variant="ghost" size="sm" onClick={() => setDetailId(null)}>
                  <ArrowLeft className="size-4" aria-hidden="true" />
                  {t("backToList")}
                </Button>
                <ReadState result={detail} rpcReady={rpcReady} refresh={refresh} />
              </div>
            ))}
        </div>
      </div>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !pending) setDeleteTarget(null);
        }}
      >
        {deleteTarget && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("deletePrompt", { name: deleteTarget.title })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>
                {intl.formatMessage({ id: "common.cancel" })}
              </AlertDialogCancel>
              <Button
                type="button"
                variant="destructive"
                disabled={pending}
                onClick={() => void remove()}
              >
                {t("delete")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </section>
  );
}

export function BusinessModelingPage(props: BusinessModelingPageProps) {
  const { t } = useBusinessModelingText();
  const { workspace } = props;
  if (!workspace)
    return (
      <div className="p-6">
        <ModelEmpty>{t("workspaceRequired")}</ModelEmpty>
      </div>
    );
  return (
    <WorkspaceModels
      key={workspace.workspaceIdentity || workspace.workspacePath}
      {...props}
      workspace={workspace}
    />
  );
}
