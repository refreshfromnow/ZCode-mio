import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { MapLayout } from "./layout.js";

interface View {
  x: number;
  y: number;
  scale: number;
}

const limitScale = (scale: number) => Math.min(3, Math.max(0.15, scale));

export function useMapViewport(layout: MapLayout) {
  const [canvas, setCanvas] = useState<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [manual, setManual] = useState<View | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; view: View } | null>(null);
  useLayoutEffect(() => {
    if (!canvas) return;
    const measure = () => {
      const { width, height } = canvas.getBoundingClientRect();
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [canvas]);

  const fit = Math.min(
    1,
    limitScale(
      Math.min(
        (size.width - 32) / Math.max(layout.width, 1),
        (size.height - 32) / Math.max(layout.height, 1),
      ),
    ),
  );
  const scale = manual?.scale ?? fit;
  const x = manual?.x ?? Math.max(16, (size.width - layout.width * fit) / 2);
  const y = manual?.y ?? (size.height - layout.height * fit) / 2;
  const zoom = useCallback(
    (factor: number, cx = size.width / 2, cy = size.height / 2) => {
      setManual((last) => {
        const view = last ?? { x, y, scale };
        const next = limitScale(view.scale * factor);
        const ratio = next / view.scale;
        return { x: cx - (cx - view.x) * ratio, y: cy - (cy - view.y) * ratio, scale: next };
      });
    },
    [scale, size.height, size.width, x, y],
  );
  useEffect(() => {
    if (!canvas) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const delta =
        event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      zoom(
        Math.exp(-Math.max(-300, Math.min(300, delta)) / 500),
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    };
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => canvas.removeEventListener("wheel", wheel);
  }, [canvas, zoom]);
  const reset = () => setManual(null);
  return {
    setCanvas,
    x,
    y,
    scale,
    zoom,
    reset,
    onPointerDown(event: PointerEvent<SVGSVGElement>) {
      if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("button"))
        return;
      drag.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        view: { x, y, scale },
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<SVGSVGElement>) {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      setManual({
        ...start.view,
        x: start.view.x + event.clientX - start.x,
        y: start.view.y + event.clientY - start.y,
      });
    },
    onLostPointerCapture() {
      drag.current = null;
    },
    onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
      if (event.target !== event.currentTarget) return;
      switch (event.key) {
        case "+":
        case "=":
          zoom(1.25);
          break;
        case "-":
          zoom(0.8);
          break;
        case "Home":
          reset();
          break;
        case "ArrowRight":
          setManual({ x: x - 48, y, scale });
          break;
        case "ArrowLeft":
          setManual({ x: x + 48, y, scale });
          break;
        case "ArrowDown":
          setManual({ x, y: y - 48, scale });
          break;
        case "ArrowUp":
          setManual({ x, y: y + 48, scale });
          break;
        default:
          return;
      }
      event.preventDefault();
    },
  };
}

export type MapViewport = ReturnType<typeof useMapViewport>;
