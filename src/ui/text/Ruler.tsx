import { useEffect, useRef, useState } from 'react';
import { RULER } from '../../core/diff/text/layout.ts';
import { useColorScheme } from '../useColorScheme.ts';
import { ignorable } from './requests.ts';

interface RulerProps {
  /** the marks of the current layout, one flag byte (see `RULER`) per bucket */
  load: (buckets: number) => Promise<Uint8Array>;
  layout: { layoutId: number; totalRows: number };
  /** CSS pixels, one bucket per pixel */
  height: number;
  first: number;
  visibleRows: number;
  onJump: (row: number) => void;
  /** the marks couldn't be loaded (superseded / cancelled requests are not reported): shown by the view */
  onError: (reason: unknown) => void;
}

const WIDTH = 14;

/**
 * Overview ruler: where in the whole diff the changes are (left half: changed in A, right half: changed in B),
 * plus the visible window. Click to jump. The marks come from the worker, one byte per pixel row.
 */
export function Ruler({ load, layout, height, first, visibleRows, onJump, onError }: RulerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [marks, setMarks] = useState<{ layoutId: number; data: Uint8Array } | null>(null);
  const buckets = Math.max(1, Math.floor(height));

  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });
  useEffect(() => {
    let active = true;
    load(buckets)
      .then((data) => active && setMarks({ layoutId: layout.layoutId, data }))
      .catch((reason: unknown) => {
        if (active && !ignorable(reason)) {
          onErrorRef.current(reason);
        }
      });
    return () => {
      active = false;
    };
    // `load` belongs to the layout: a new layout id is what makes new marks necessary
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.layoutId, buckets]);

  // redraw with the other colours when the system switches light / dark
  const scheme = useColorScheme();
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) {
      return;
    }
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(WIDTH * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, WIDTH, height);

    const css = getComputedStyle(canvas);
    const colorA = css.getPropertyValue('--changed-a').trim() || '#b24444';
    const colorB = css.getPropertyValue('--changed-b').trim() || '#417076';
    const colorWindow = css.getPropertyValue('--ruler-window').trim() || 'rgba(127,127,127,0.25)';

    if (layout.totalRows > 0) {
      const top = (first / layout.totalRows) * height;
      const windowHeight = Math.max(4, (visibleRows / layout.totalRows) * height);
      context.fillStyle = colorWindow;
      context.fillRect(0, top, WIDTH, windowHeight);
    }
    if (marks && marks.layoutId === layout.layoutId) {
      const step = height / marks.data.length;
      marks.data.forEach((flags, bucket) => {
        if (flags === 0) {
          return;
        }
        const y = bucket * step;
        // at least 2 px, so single-line changes in huge files stay visible
        const markHeight = Math.max(2, step);
        if (flags & (RULER.DELETE | RULER.REPLACE)) {
          context.fillStyle = colorA;
          context.fillRect(1, y, WIDTH / 2 - 1, markHeight);
        }
        if (flags & (RULER.INSERT | RULER.REPLACE)) {
          context.fillStyle = colorB;
          context.fillRect(WIDTH / 2, y, WIDTH / 2 - 1, markHeight);
        }
      });
    }
  }, [marks, layout, height, first, visibleRows, scheme]);

  return (
    <canvas
      ref={canvasRef}
      className="ruler"
      role="img"
      aria-label="Overview of all changes; click to jump"
      style={{ width: WIDTH, height }}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onJump(Math.floor(((event.clientY - rect.top) / rect.height) * layout.totalRows));
      }}
    />
  );
}
