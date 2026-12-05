import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useColorScheme } from '../useColorScheme.ts';

/** Reads a CSS variable (`--accent`) of the canvas, so drawings follow the colour scheme. */
export type ColorOf = (name: string) => string;

export type Draw = (context: CanvasRenderingContext2D, width: number, color: ColorOf, font: string) => void;

/**
 * A canvas as wide as its parent, drawn sharp on high-density screens. `draw` runs again when it changes (memoize it
 * with `useCallback`), the width changes, or the system switches between light and dark.
 */
export function useCanvas(height: number, draw: Draw) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const scheme = useColorScheme();

  useLayoutEffect(() => {
    const parent = canvasRef.current?.parentElement;
    if (!parent) {
      return;
    }
    const update = () => setWidth(Math.floor(parent.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || width <= 0) {
      return;
    }
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const style = getComputedStyle(canvas);
    const color: ColorOf = (name) => style.getPropertyValue(name).trim();
    context.clearRect(0, 0, width, height);
    draw(context, width, color, style.fontFamily);
  }, [draw, width, height, scheme]);

  return { canvasRef, width, style: { width: width > 0 ? width : '100%', height } };
}

/** A short form of a number for axis labels: 1.5k, 2.3M, 0.25. */
export function shortNumber(value: number): string {
  const size = Math.abs(value);
  if (size >= 1e9) {
    return `${trim(value / 1e9)}G`;
  }
  if (size >= 1e6) {
    return `${trim(value / 1e6)}M`;
  }
  if (size >= 1e4) {
    return `${trim(value / 1e3)}k`;
  }
  return trim(value);
}

function trim(value: number): string {
  return String(Number(value.toPrecision(3)));
}

/** `text` cut to `width` pixels with an ellipsis. */
export function fitText(context: CanvasRenderingContext2D, text: string, width: number): string {
  if (width <= 0) {
    return '';
  }
  if (context.measureText(text).width <= width) {
    return text;
  }
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (context.measureText(`${text.slice(0, middle)}…`).width <= width) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low === 0 ? '' : `${text.slice(0, low)}…`;
}
