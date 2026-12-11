export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function serializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function upsert<T>(
  base: readonly T[],
  incoming: readonly T[],
  keyOf: (item: T) => string,
): T[] {
  const entries = new Map(base.map((item) => [keyOf(item), item]));
  for (const item of incoming) entries.set(keyOf(item), item);
  return [...entries.values()];
}
