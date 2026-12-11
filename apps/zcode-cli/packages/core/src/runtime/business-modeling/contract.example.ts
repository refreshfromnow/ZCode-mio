import type { BusinessModelingStorePort, BusinessModelOrigin } from "./contract.js";

export function submitCatalog(store: BusinessModelingStorePort, origin: BusinessModelOrigin) {
  return store.submitApi(origin, null, {
    target: "https://catalog.example.test",
    paths: { "/catalog": { get: { responses: { "200": { description: "Catalog" } } } } },
  });
}
