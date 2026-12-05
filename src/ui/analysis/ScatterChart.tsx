import { useCallback } from 'react';
import { shortNumber, useCanvas, type Draw } from './canvas.ts';

const HEIGHT = 240;
const PAD = 40;

/**
 * Old against new value (`[a0, b0, a1, b1, ...]`), one dot per change, both axes on the same scale: dots on the
 * dashed line y = x didn't change, above it they grew, below it they shrank.
 */
export function ScatterChart({ points, sampled }: { points: number[]; sampled: boolean }) {
  let low = Infinity;
  let high = -Infinity;
  for (const value of points) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (low === high) {
    low -= 1;
    high += 1;
  }

  const draw = useCallback<Draw>(
    (context, width, color, font) => {
      const size = Math.min(HEIGHT - PAD, width - PAD - 8);
      const left = PAD;
      const top = 6;
      const scale = (value: number) => ((value - low) / (high - low)) * size;
      context.strokeStyle = color('--border');
      context.strokeRect(left - 0.5, top - 0.5, size + 1, size + 1);
      context.strokeStyle = color('--muted');
      context.setLineDash([4, 4]);
      context.beginPath();
      context.moveTo(left, top + size);
      context.lineTo(left + size, top);
      context.stroke();
      context.setLineDash([]);

      context.fillStyle = color('--accent');
      context.globalAlpha = points.length > 400 ? 0.45 : 0.75;
      for (let i = 0; i + 1 < points.length; i += 2) {
        const x = left + scale(points[i] as number);
        const y = top + size - scale(points[i + 1] as number);
        context.beginPath();
        context.arc(x, y, 2.5, 0, 2 * Math.PI);
        context.fill();
      }
      context.globalAlpha = 1;

      context.font = `11px ${font}`;
      context.fillStyle = color('--muted');
      context.textBaseline = 'top';
      context.textAlign = 'left';
      context.fillText(shortNumber(low), left, top + size + 4);
      context.textAlign = 'right';
      context.fillText(`${shortNumber(high)}  old (A) →`, left + size, top + size + 4);
      context.textBaseline = 'top';
      context.fillText(shortNumber(high), left - 6, top);
      context.textBaseline = 'bottom';
      context.fillText(shortNumber(low), left - 6, top + size);
      context.save();
      context.translate(10, top + size / 2);
      context.rotate(-Math.PI / 2);
      context.textAlign = 'center';
      context.textBaseline = 'top';
      context.fillText('new (B) →', 0, 0);
      context.restore();
    },
    [points, low, high],
  );
  const { canvasRef, style } = useCanvas(HEIGHT, draw);
  const count = points.length / 2;

  return (
    <figure className="chart">
      <canvas ref={canvasRef} style={style} role="img" aria-label={`Old against new value for ${count} changes`} />
      <figcaption className="hint">
        Each dot: old value (A) to the right, new value (B) up; on the dashed line nothing changed.
        {sampled && ` A sample of ${count} changes.`}
      </figcaption>
    </figure>
  );
}
