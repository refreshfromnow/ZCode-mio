import {
  BUSINESS_LOGIC_SECTIONS,
  SOURCE_HTTP_METHODS,
  SOURCE_MODEL_ENUMS,
} from "@zcode/shared/business-modeling";
import { z } from "zod";

const MAX_PAGE_SIZE = 30;
const submissionFields = {
  target: z.string().max(2_048).optional().describe("本次建模的目标站点，各批次使用同一站点。"),
  source: z.string().max(200).optional().describe("工作区内的源码范围。"),
  title: z.string().max(200).optional().describe("建模记录的标题。"),
  note: z.string().max(2_000).optional().describe("写入建模时间线的备注。"),
};

export const readSchema = z.strictObject({
  id: z.string().trim().min(1).optional().describe("Record ID from the workspace list."),
  target: z.string().trim().min(1).optional().describe("Exact target site for a list request."),
  currentSessionOnly: z.boolean().optional().describe("Limit the list to this session."),
  part: z.enum(["guide", "overview", "document", "entities", "apis", "logic"]).optional(),
  section: z.enum(BUSINESS_LOGIC_SECTIONS).optional().describe("Required when part is logic."),
  module: z.string().optional().describe("Source module filter when part is apis."),
  search: z.string().max(2_000).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
});

const description = z.string().optional().describe("业务含义或补充说明。");
const note = z.string().optional().describe("源码中的实现细节或判断依据。");
const apiEntitySchema = z.object({
  name: z.string().describe("业务实体名称。同名实体在原位置整项更新，请附上要保留的字段和关系。"),
  description,
  fields: z
    .array(
      z.object({
        name: z.string().describe("字段名称。"),
        type: z.string().optional().describe("字段类型。"),
        description,
      }),
    )
    .optional()
    .describe("实体的字段。"),
  relations: z
    .array(
      z.object({
        target: z.string().describe("关联实体的名称。"),
        kind: z.string().optional().describe("关系类型，例如一对多。"),
        description,
      }),
    )
    .optional()
    .describe("与其他实体的关系。"),
});

const jsonObject = z.record(z.string(), z.json());
export const apiSchema = z.strictObject({
  ...submissionFields,
  openapi: jsonObject
    .optional()
    .describe("OpenAPI 3.x 文档。首次提交用作初稿，后续默认与草稿合并。"),
  replaceDocument: z
    .boolean()
    .optional()
    .describe("默认 false。与 openapi 同传且为 true 时整份替换文档。"),
  info: jsonObject
    .optional()
    .describe("按字段合并 OpenAPI info，可单独更新 title、version 或 description。"),
  servers: z
    .array(jsonObject)
    .optional()
    .describe("替换 OpenAPI 服务器列表。每项包含 url，可附 description。"),
  paths: jsonObject
    .optional()
    .describe("本批 OpenAPI 路径。按路径名更新整个路径项，保留其他路径。"),
  components: jsonObject.optional().describe("本批 OpenAPI 组件。按组件类别和名称合并。"),
  entities: z
    .array(apiEntitySchema)
    .optional()
    .describe("本批业务实体，按 name 合并并保留其他实体。"),
  replaceEntities: z
    .boolean()
    .optional()
    .describe("默认 false。与 entities 同传且为 true 时整表替换实体。"),
});

const locationSchema = z.object({
  file: z.string().describe("工作区相对 POSIX 文件路径，例如 src/orders.ts。"),
  line: z.number().int().min(1).describe("起始行号，从 1 开始。"),
  endLine: z.number().int().min(1).optional().describe("结束行号，须大于或等于 line。"),
});
const locations = z.array(locationSchema).min(1).describe("支持此项结论的源码位置，至少一处。");

const apiMappingSchema = z.object({
  method: z
    .string()
    .describe(`HTTP 方法，支持 ${SOURCE_HTTP_METHODS.join("/")}，保存时统一转大写。`),
  path: z.string().trim().startsWith("/").describe("以 / 开头且不含空白的路由。"),
  module: z.string().optional().describe("接口所属模块。"),
  summary: z.string().optional().describe("接口用途。"),
  confidence: z
    .enum(SOURCE_MODEL_ENUMS.confidence)
    .optional()
    .describe("verified 表示已核对，inferred 表示根据源码推断。"),
  notes: z.string().optional().describe("接口备注。未找到身份、权限或资源归属校验时在此说明。"),
  handler: z
    .object({
      name: z.string().describe("接口入口处理器的名称。"),
      location: locationSchema,
    })
    .describe("接收该请求的处理器及其源码位置。"),
  callChain: z
    .array(
      z.object({
        layer: z.enum(SOURCE_MODEL_ENUMS.callLayer).describe("被调用代码所属的层。"),
        name: z.string().describe("被调用的函数或方法。"),
        location: locationSchema,
        note,
      }),
    )
    .describe("按调用顺序记录。没有更深调用时传 []。"),
  dataAccess: z
    .array(
      z.object({
        operation: z.enum(SOURCE_MODEL_ENUMS.dataOperation).describe("读或写。"),
        table: z.string().describe("访问的表名。"),
        columns: z.array(z.string()).optional().describe("访问的列名。"),
        via: z.string().optional().describe("访问数据使用的方法或组件。"),
        location: locationSchema,
      }),
    )
    .describe("数据库访问。没有数据库访问时传 []。"),
  authChecks: z
    .array(
      z.object({
        kind: z.enum(SOURCE_MODEL_ENUMS.authKind).describe("校验类型。"),
        note,
        location: locationSchema,
      }),
    )
    .describe("身份、权限或资源归属校验。未找到时必须传 [] 并在 notes 中说明。"),
  externalCalls: z
    .array(
      z.object({
        kind: z.enum(SOURCE_MODEL_ENUMS.externalKind).describe("外部调用类型。"),
        target: z.string().describe("被访问的服务、队列、缓存或文件。"),
        note,
        location: locationSchema,
      }),
    )
    .describe("外部调用。没有外部调用时传 []。"),
});

const nameAndMeaning = z.object({
  name: z.string().describe("源码中使用的名称。"),
  meaning: z.string().optional().describe("业务含义。"),
});
const logicFields = {
  entities: z
    .array(
      z.object({
        name: z.string().describe("源码实体名称。"),
        description,
        table: z.string().optional().describe("对应的数据表。"),
        owner: z.string().optional().describe("该资源归属的主体。"),
        fields: z.array(nameAndMeaning).optional().describe("实体字段及业务含义。"),
        locations,
      }),
    )
    .optional()
    .describe("源码中的业务实体。"),
  relations: z
    .array(
      z.object({
        from: z.string().describe("起点实体名称。"),
        to: z.string().describe("终点实体名称。"),
        kind: z.string().describe("实体之间的关系类型。"),
        description,
        locations,
      }),
    )
    .optional()
    .describe("业务实体之间的关系。"),
  stateMachines: z
    .array(
      z.object({
        subject: z.string().describe("状态机所属的业务主体。"),
        field: z.string().optional().describe("存储状态的字段。"),
        description,
        initial: z.string().optional().describe("初始状态，须引用 states 中的名称。"),
        states: z
          .array(nameAndMeaning)
          .min(1)
          .describe("至少一项。每个状态包含唯一的 name 和可选的 meaning。"),
        transitions: z
          .array(
            z.object({
              from: z.string().describe("起始状态的名称。"),
              to: z.string().describe("目标状态的名称。"),
              trigger: z.string().optional().describe("触发状态迁移的事件或接口。"),
              guard: z.string().optional().describe("迁移的前置条件。"),
              effect: z.string().optional().describe("迁移产生的效果。"),
              locations,
            }),
          )
          .describe("状态迁移，from 和 to 均须引用 states 中的名称。"),
        locations,
      }),
    )
    .optional()
    .describe("业务主体的状态和迁移。"),
  rules: z
    .array(
      z.object({
        id: z.string().describe("业务规则的唯一标识。"),
        kind: z.enum(SOURCE_MODEL_ENUMS.ruleKind).describe("业务规则类型。"),
        subject: z.string().describe("规则适用的主体。"),
        statement: z.string().describe("具体的规则内容。"),
        apis: z.array(z.string()).optional().describe("关联的接口，例如 GET /orders。"),
        note,
        locations,
      }),
    )
    .optional()
    .describe("前置条件、后置条件、不变条件及资源归属规则。"),
  apiDependencies: z
    .array(
      z.object({
        from: z.string().describe("起点接口，例如 POST /orders。"),
        to: z.string().describe("终点接口，例如 GET /items。"),
        kind: z.enum(SOURCE_MODEL_ENUMS.dependencyKind).describe("接口依赖类型。"),
        description,
        locations,
      }),
    )
    .optional()
    .describe("接口之间的依赖。"),
};

export const sourceSchema = z.strictObject({
  ...submissionFields,
  apis: z.array(apiMappingSchema).optional().describe("本批接口的源码映射。"),
  ...logicFields,
  logic: z
    .strictObject(logicFields)
    .optional()
    .describe("也可将五张逻辑表放在此处，同一张表只提交一次。"),
});

export const doneSchema = z.strictObject({
  status: z.enum(["done", "failed"]).optional(),
  note: submissionFields.note,
});
