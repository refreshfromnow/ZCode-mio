import { createContext, useContext } from "react";
import { Copy, FileCode2 } from "lucide-react";
import type { CodeLocation } from "@zcode/shared/business-modeling";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useBusinessModelingText } from "./BusinessModelPresentation.js";
import { formatModelCodeLocation } from "./codeLocationPresentation.js";

export const CodeLocationContext = createContext<{
  root: string;
  open(location: CodeLocation, trigger: HTMLButtonElement): void;
}>({ root: "", open: () => {} });

export function CodeLocationView({ location }: { location: CodeLocation }) {
  const { t } = useBusinessModelingText();
  const { root, open } = useContext(CodeLocationContext);
  const full = formatModelCodeLocation(location, "");
  const display = formatModelCodeLocation(location, root);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(full);
      toast(t("copied"));
    } catch {
      toast(t("copyError"));
    }
  };

  return (
    <span className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-surface">
      <button
        type="button"
        title={full}
        aria-label={t("previewLocation", { path: full })}
        className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left font-mono text-ui-xs text-foreground hover:bg-surface-hover hover:underline focus-visible:outline-ring"
        onClick={(event) => open(location, event.currentTarget)}
      >
        <FileCode2 className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
        <span className="truncate">{display}</span>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-6 shrink-0"
        title={t("copyLocation")}
        aria-label={t("copyLocation")}
        onClick={() => void copy()}
      >
        <Copy className="size-3" aria-hidden="true" />
      </Button>
    </span>
  );
}

export function CodeLocations({ locations }: { locations: readonly CodeLocation[] }) {
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5">
      {locations.map((location, index) => (
        <CodeLocationView
          key={`${formatModelCodeLocation(location, "")}-${index}`}
          location={location}
        />
      ))}
    </div>
  );
}
