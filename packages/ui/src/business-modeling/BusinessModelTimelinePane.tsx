import type { BusinessModelEvent } from "@zcode/shared/business-modeling";
import { cn } from "@/components/lib/utils.js";
import {
  ModelCountSummary,
  ModelEmpty,
  useBusinessModelingText,
  useModelDateFormat,
} from "./BusinessModelPresentation.js";

const tones: Record<BusinessModelEvent["kind"], string> = {
  created: "bg-brand",
  submitted: "bg-brand",
  done: "bg-success",
  manual: "bg-foreground-subtle",
  failed: "bg-destructive",
};

export function BusinessModelTimelinePane({ events }: { events: readonly BusinessModelEvent[] }) {
  const { t } = useBusinessModelingText();
  const dateFormat = useModelDateFormat();
  if (!events.length) return <ModelEmpty>{t("emptyTimeline")}</ModelEmpty>;
  return (
    <ol className="ml-1 border-l border-border">
      {events.map((event, index) => (
        <li key={`${event.at}-${index}`} className="relative space-y-1 pb-5 pl-5 last:pb-0">
          <span
            aria-hidden="true"
            className={cn(
              "absolute top-2 -left-1 size-2 rounded-full ring-2 ring-background",
              tones[event.kind],
            )}
          />
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="text-ui-base font-medium">{t(`event.${event.kind}`)}</h3>
            <time dateTime={event.at} className="text-ui-sm text-foreground-subtle">
              {dateFormat.format(new Date(event.at))}
            </time>
          </div>
          {event.kind === "submitted" && (
            <div className="flex flex-wrap gap-x-4 text-ui-sm text-foreground-subtle">
              <ModelCountSummary counts={event} kind="interfaces" />
              <ModelCountSummary counts={event} kind="source" />
            </div>
          )}
          {event.note && <p className="whitespace-pre-wrap break-words text-ui-sm">{event.note}</p>}
        </li>
      ))}
    </ol>
  );
}
