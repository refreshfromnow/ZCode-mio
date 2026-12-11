import type { BusinessModelEntity } from "@zcode/shared/business-modeling";
import { Badge } from "@/components/ui/badge.js";
import { ModelTable, useBusinessModelingText } from "./BusinessModelPresentation.js";

export function BusinessModelEntitiesPane({
  entities,
}: {
  entities: readonly BusinessModelEntity[];
}) {
  const { t } = useBusinessModelingText();
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      {entities.map((entity) => (
        <section
          key={entity.name}
          className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-4"
        >
          <h3 className="break-words text-ui-lg font-medium">{entity.name}</h3>
          {entity.description && (
            <p className="whitespace-pre-wrap break-words text-ui-sm text-foreground-subtle">
              {entity.description}
            </p>
          )}
          {Boolean(entity.fields?.length) && (
            <ModelTable headers={[t("field"), t("type"), t("description")]}>
              {entity.fields?.map((field) => (
                <tr key={field.name}>
                  <td className="break-all font-mono">{field.name}</td>
                  <td className="font-mono text-foreground-subtle">
                    {field.type || t("unrecorded")}
                  </td>
                  <td className="whitespace-pre-wrap break-words">{field.description || "—"}</td>
                </tr>
              ))}
            </ModelTable>
          )}
          {Boolean(entity.relations?.length) && (
            <div className="flex flex-wrap gap-1.5">
              {entity.relations?.map((relation) => (
                <Badge
                  key={JSON.stringify([relation.target, relation.kind])}
                  variant="outline"
                  title={relation.description}
                  className="h-auto max-w-full whitespace-normal break-words"
                >
                  {relation.kind ? `${relation.kind} · ${relation.target}` : relation.target}
                  {relation.description ? ` · ${relation.description}` : ""}
                </Badge>
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
