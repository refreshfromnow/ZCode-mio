import { endpointsOf } from "./openapi.js";
import { formatCodeLocation } from "./source-model.js";
import type {
  BusinessModelExport,
  BusinessModelExportFormat,
  BusinessModelRecord,
  CodeLocation,
} from "./types.js";

const FORMATS = {
  json: { suffix: ".openapi.json", mimeType: "application/json" },
  yaml: { suffix: ".openapi.yaml", mimeType: "application/yaml" },
  record: { suffix: ".business-model.json", mimeType: "application/json" },
  markdown: { suffix: ".business-model.md", mimeType: "text/markdown" },
} as const;

function cell(text: string | undefined): string {
  return (text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\|`*_[\]]/g, "\\$&");
}

function table(
  lines: string[],
  heading: string,
  columns: string[],
  rows: Array<Array<string | undefined>>,
): void {
  lines.push("", heading, "");
  if (!rows.length) {
    lines.push("暂无记录。");
    return;
  }
  const row = (values: Array<string | undefined>) => `| ${values.map(cell).join(" | ")} |`;
  lines.push(row(columns), row(columns.map(() => "---")), ...rows.map(row));
}

function locations(items: CodeLocation[]): string {
  return items.map(formatCodeLocation).join("、");
}

function markdown(record: BusinessModelRecord): string {
  const lines = [
    `# ${cell(record.title)}`,
    "",
    "## 概览",
    "",
    `- 状态 ${record.status}`,
    `- 会话 ${cell(record.sessionTitle)}（${cell(record.sessionId)}）`,
    `- 目标站点 ${cell(record.target) || "未指定"}`,
    `- 源码范围 ${cell(record.source) || "未指定"}`,
    `- 接口 ${record.operationCount} 个，路径 ${record.pathCount} 条，业务实体 ${record.entityCount} 个`,
    `- 源码映射 ${record.apiCount} 条，状态机 ${record.stateMachineCount} 个，规则 ${record.ruleCount} 条`,
    `- 更新时间 ${record.updatedAt}`,
  ];
  if (record.error) lines.push(`- 结束说明 ${cell(record.error)}`);
  table(
    lines,
    "## 接口清单",
    ["方法", "路径", "摘要"],
    endpointsOf(record.openapi).map((api) => [api.method.toUpperCase(), api.path, api.summary]),
  );
  table(
    lines,
    "## 业务实体",
    ["实体", "描述", "字段", "关系"],
    record.entities.map((entity) => [
      entity.name,
      entity.description,
      entity.fields
        ?.map(({ name, type, description }) => [name, type, description].filter(Boolean).join(" "))
        .join("、"),
      entity.relations
        ?.map(({ target, kind, description }) =>
          [target, kind, description].filter(Boolean).join(" "),
        )
        .join("、"),
    ]),
  );
  lines.push("", "## API 源码映射");
  if (!record.apis.length) lines.push("", "暂无记录。");
  for (const api of record.apis) {
    lines.push("", `### ${cell(`${api.method} ${api.path}`)}`, "");
    lines.push(
      `- 处理器 ${cell(api.handler.name)}（${cell(formatCodeLocation(api.handler.location))}）`,
    );
    if (api.module) lines.push(`- 模块 ${cell(api.module)}`);
    if (api.summary) lines.push(`- 摘要 ${cell(api.summary)}`);
    if (api.confidence) lines.push(`- 可信度 ${api.confidence}`);
    if (api.notes) lines.push(`- 备注 ${cell(api.notes)}`);
    table(
      lines,
      "#### 调用链",
      ["分层", "调用", "备注", "位置"],
      api.callChain.map((item) => [
        item.layer,
        item.name,
        item.note,
        formatCodeLocation(item.location),
      ]),
    );
    table(
      lines,
      "#### 数据访问",
      ["操作", "表", "列", "访问方式", "位置"],
      api.dataAccess.map((item) => [
        item.operation,
        item.table,
        item.columns?.join("、"),
        item.via,
        formatCodeLocation(item.location),
      ]),
    );
    table(
      lines,
      "#### 权限校验",
      ["类型", "备注", "位置"],
      api.authChecks.map((item) => [item.kind, item.note, formatCodeLocation(item.location)]),
    );
    table(
      lines,
      "#### 外部调用",
      ["类型", "目标", "备注", "位置"],
      api.externalCalls.map((item) => [
        item.kind,
        item.target,
        item.note,
        formatCodeLocation(item.location),
      ]),
    );
  }
  lines.push("", "## 业务逻辑");
  const { entities, relations, stateMachines, rules, apiDependencies } = record.logic;
  table(
    lines,
    "### 实体",
    ["实体", "描述", "数据表", "归属", "字段", "位置"],
    entities.map((item) => [
      item.name,
      item.description,
      item.table,
      item.owner,
      item.fields?.map(({ name, meaning }) => [name, meaning].filter(Boolean).join(" ")).join("、"),
      locations(item.locations),
    ]),
  );
  table(
    lines,
    "### 关系",
    ["起点", "终点", "类型", "描述", "位置"],
    relations.map((item) => [
      item.from,
      item.to,
      item.kind,
      item.description,
      locations(item.locations),
    ]),
  );
  table(
    lines,
    "### 状态机",
    ["主体", "字段", "描述", "初始状态", "状态", "位置"],
    stateMachines.map((item) => [
      item.subject,
      item.field,
      item.description,
      item.initial,
      item.states.map(({ name, meaning }) => [name, meaning].filter(Boolean).join(" ")).join("、"),
      locations(item.locations),
    ]),
  );
  for (const machine of stateMachines) {
    table(
      lines,
      `#### ${cell(machine.subject)}的状态迁移`,
      ["起始", "结束", "触发", "条件", "效果", "位置"],
      machine.transitions.map((item) => [
        item.from,
        item.to,
        item.trigger,
        item.guard,
        item.effect,
        locations(item.locations),
      ]),
    );
  }
  table(
    lines,
    "### 规则",
    ["ID", "类型", "主体", "规则", "接口", "备注", "位置"],
    rules.map((item) => [
      item.id,
      item.kind,
      item.subject,
      item.statement,
      item.apis?.join("、"),
      item.note,
      locations(item.locations),
    ]),
  );
  table(
    lines,
    "### API 依赖",
    ["起点", "终点", "类型", "描述", "位置"],
    apiDependencies.map((item) => [
      item.from,
      item.to,
      item.kind,
      item.description,
      locations(item.locations),
    ]),
  );
  return `${lines.join("\n")}\n`;
}

export function exportBusinessModel(
  record: BusinessModelRecord,
  format: BusinessModelExportFormat,
  options?: { stringifyYaml?: (value: unknown) => string },
): BusinessModelExport {
  const { suffix, mimeType } = FORMATS[format];
  const title = record.title
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, "-")
    .trim()
    .replace(/[. ]+$/, "");
  const safeTitle = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(title)
    ? `_${title}`
    : title;
  const filename = `${safeTitle || "business-model"}${suffix}`;
  switch (format) {
    case "json":
      return { filename, mimeType, content: `${JSON.stringify(record.openapi, null, 2)}\n` };
    case "record":
      return { filename, mimeType, content: `${JSON.stringify(record, null, 2)}\n` };
    case "markdown":
      return { filename, mimeType, content: markdown(record) };
    case "yaml": {
      if (!options?.stringifyYaml) throw new Error("导出 YAML 需要提供序列化器。");
      return { filename, mimeType, content: options.stringifyYaml(record.openapi) };
    }
  }
}
