import { useEffect, useState } from "react";

export type BusinessModelLoad<T> =
  | { status: "ready"; data: T }
  | { status: "error"; error: unknown }
  | { status: "unsupported" };

export function isUnsupportedBusinessModeling(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (
    ("code" in error && (error.code === -32601 || error.code === "METHOD_NOT_FOUND")) ||
    ("message" in error &&
      typeof error.message === "string" &&
      /method not found|unknown method/i.test(error.message))
  );
}

export function useBusinessModelRequest<T>(
  request: ((signal: AbortSignal) => Promise<T>) | null,
  revision = 0,
): BusinessModelLoad<T> | null {
  const [snapshot, setSnapshot] = useState<{
    request: typeof request;
    result: BusinessModelLoad<T>;
  }>();

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const publish = (result: BusinessModelLoad<T>) => {
      if (!controller.signal.aborted) setSnapshot({ request, result });
    };
    void Promise.resolve()
      .then(() => request(controller.signal))
      .then(
        (data) => publish({ status: "ready", data }),
        (error: unknown) =>
          publish(
            isUnsupportedBusinessModeling(error)
              ? { status: "unsupported" }
              : { status: "error", error },
          ),
      );
    return () => controller.abort();
  }, [request, revision]);

  return snapshot?.request === request ? snapshot.result : null;
}
