import { mergeBusinessEntities, normalizeLocation, validateOpenApiDocument } from "./contract.js";

export const documentProblems = validateOpenApiDocument({
  openapi: "3.1.0",
  info: { title: "Catalog", version: "1.0.0" },
  paths: { "/items": { get: { responses: { "200": { description: "Items" } } } } },
});

export const catalogEntities = mergeBusinessEntities(
  [{ name: "Catalog" }, { name: "Item" }],
  [{ name: "Item", fields: [{ name: "sku", type: "string" }] }],
);

export const locationProblems: string[] = [];
export const catalogLocation = normalizeLocation(
  { file: "C:\\workspace\\src\\catalog.ts", line: 12 },
  "handler",
  "C:/workspace",
  locationProblems,
);
