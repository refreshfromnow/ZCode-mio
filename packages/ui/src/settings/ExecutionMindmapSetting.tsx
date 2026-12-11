import { useState } from "react";
import { TID_SETTINGS_EXECUTION_MINDMAP_SWITCH } from "@zcode/shared/test-ids";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { runUserActionAsync } from "@/lib/userActionTelemetry.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

export function ExecutionMindmapSetting() {
  const { intl } = useZCodeIntl();
  const services = useBaseWorkspaceServices();
  const { settings, loading, update } = useSettings({ services });
  const [saving, setSaving] = useState(false);
  const label = intl.formatMessage({ id: "settings.executionMindmap" });

  const save = async (enabled: boolean) => {
    setSaving(true);
    try {
      await runUserActionAsync({
        input: {
          featureId: "settings.conversation",
          action: "toggle_execution_mindmap",
          trigger: "switch",
        },
        operation: () => update({ executionMindmapEnabled: enabled }),
        completed: {
          resultSource: "shared_settings",
          stateAfter: enabled ? "enabled" : "disabled",
        },
        failureStage: "settings_commit",
      });
    } catch (error) {
      logger.warn("[settings] 保存执行思维导图设置失败", { error: String(error) });
      toast(intl.formatMessage({ id: "settings.executionMindmapSaveError" }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="settings.executionMindmap"
      controlLayout="wide"
      label={label}
      description={intl.formatMessage({ id: "settings.executionMindmapDescription" })}
      control={
        <Switch
          data-testid={TID_SETTINGS_EXECUTION_MINDMAP_SWITCH}
          aria-label={label}
          checked={settings?.executionMindmapEnabled !== false}
          disabled={loading || saving}
          onCheckedChange={(enabled) => void save(enabled)}
        />
      }
    />
  );
}
