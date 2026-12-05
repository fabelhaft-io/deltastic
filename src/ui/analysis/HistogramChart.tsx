import { useCallback, useState, type MouseEvent } from 'react';
import type { Histogram } from '../../core/analyze/values.ts';
import { formatNumber } from '../format.ts';
import { shortNumber, useCanvas, type Draw } from './canvas.ts';

const HEIGHT = 150;
const LEFT = 40;
const BOTTOM = 18;
const TOP = 6;

interface HistogramChartProps {
  histogram: Histogram;
  /** after each value: `%` */
  unit: string;
  /** what is counted: `changes` */
  label: string;
}

/** Bars over equal bins; the axis shows the range, pointing at a bar shows its bin and count. */
export function HistogramChart({ histogram, unit, label }: HistogramChartProps) {
  const [hover, setHover] = useState<string | null>(null);
  const { min, max, counts } = histogram;
  const highest = Math.max(1, ...counts);

  const draw = useCallback<Draw>(
    (context, width, color, font) => {
      const plot = width - LEFT - 4;
      const height = HEIGHT - BOTTOM - TOP;
      context.font = `11px ${font}`;
      context.fillStyle = color('--muted');
      context.textAlign = 'right';
      context.textBaseline = 'top';
      context.fillText(shortNumber(highest), LEFT - 6, TOP);
      context.textBaseline = 'bottom';
      context.fillText('0', LEFT - 6, TOP + height);
      context.strokeStyle = color('--border');
      context.beginPath();
      context.moveTo(LEFT - 0.5, TOP);
      context.lineTo(LEFT - 0.5, TOP + height + 0.5);
      context.lineTo(LEFT + plot, TOP + height + 0.5);
      context.stroke();

      const bar = plot / Math.max(1, counts.length);
      context.fillStyle = color('--accent');
      counts.forEach((count, i) => {
        const h = (count / highest) * height;
        if (count > 0) {
          context.fillRect(LEFT + i * bar + 1, TOP + height - Math.max(1, h), Math.max(1, bar - 2), Math.max(1, h));
        }
      });
      // zero, if inside the range: where "no difference" is
      if (min < 0 && max > 0) {
        const x = LEFT + ((0 - min) / (max - min)) * plot;
        context.strokeStyle = color('--muted');
        context.setLineDash([3, 3]);
        context.beginPath();
        context.moveTo(Math.round(x) + 0.5, TOP);
        context.lineTo(Math.round(x) + 0.5, TOP + height);
        context.stroke();
        context.setLineDash([]);
      }
      context.fillStyle = color('--muted');
      context.textBaseline = 'top';
      context.textAlign = 'left';
      context.fillText(`${shortNumber(min)}${unit}`, LEFT, TOP + height + 4);
      context.textAlign = 'right';
      context.fillText(`${shortNumber(max)}${unit}`, LEFT + plot, TOP + height + 4);
    },
    [counts, highest, min, max, unit],
  );
  const { canvasRef, width, style } = useCanvas(HEIGHT, draw);

  const describe = (event: MouseEvent<HTMLCanvasElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left - LEFT;
    const plot = width - LEFT - 4;
    const bin = Math.floor((x / plot) * counts.length);
    if (bin < 0 || bin >= counts.length) {
      setHover(null);
      return;
    }
    const binWidth = (max - min) / counts.length;
    const from = min + bin * binWidth;
    const count = counts[bin] ?? 0;
    setHover(`${shortNumber(from)}${unit} to ${shortNumber(from + binWidth)}${unit}: ${formatNumber(count)} ${label}`);
  };

  return (
    <figure className="chart">
      <canvas
        ref={canvasRef}
        style={style}
        onMouseMove={describe}
        onMouseLeave={() => setHover(null)}
        role="img"
        aria-label={`Histogram of ${label} from ${shortNumber(min)}${unit} to ${shortNumber(max)}${unit}`}
      />
      <figcaption className="hint chart-hover">{hover ?? 'Point at a bar to see its range.'}</figcaption>
    </figure>
  );
}
