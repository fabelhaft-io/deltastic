import { useCallback } from 'react';
import type { MovesSummary } from '../../core/analyze/moves.ts';
import { formatNumber } from '../format.ts';
import { useCanvas, type Draw } from './canvas.ts';

const HEIGHT = 150;
const TOP = 22;
const BOTTOM = HEIGHT - 22;
const LEFT = 24;

/**
 * Where the moved elements went: positions in A on the upper line, in B on the lower one, a line per moved element.
 * Lines leaning far show elements that moved far; many parallel lines a block that moved together.
 */
export function MovesChart({ moves }: { moves: MovesSummary }) {
  const { pairs, lengthA, lengthB } = moves;
  const draw = useCallback<Draw>(
    (context, width, color, font) => {
      const right = width - 8;
      const xA = (position: number) => LEFT + ((position + 0.5) / Math.max(1, lengthA)) * (right - LEFT);
      const xB = (position: number) => LEFT + ((position + 0.5) / Math.max(1, lengthB)) * (right - LEFT);
      context.lineWidth = 2;
      context.strokeStyle = color('--changed-a');
      context.beginPath();
      context.moveTo(LEFT, TOP);
      context.lineTo(right, TOP);
      context.stroke();
      context.strokeStyle = color('--changed-b');
      context.beginPath();
      context.moveTo(LEFT, BOTTOM);
      context.lineTo(right, BOTTOM);
      context.stroke();
      // few lines: each one clearly; many: their density
      const lines = pairs.length / 2;
      context.lineWidth = lines > 200 ? 1 : 1.5;
      context.strokeStyle = color('--accent');
      context.globalAlpha = lines > 200 ? 0.35 : 0.85;
      context.beginPath();
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        context.moveTo(xA(pairs[i] as number), TOP);
        context.lineTo(xB(pairs[i + 1] as number), BOTTOM);
      }
      context.stroke();
      context.globalAlpha = 1;
      context.font = `12px ${font}`;
      context.fillStyle = color('--fg');
      context.textBaseline = 'middle';
      context.textAlign = 'left';
      context.fillText('A', 4, TOP);
      context.fillText('B', 4, BOTTOM);
      context.fillStyle = color('--muted');
      context.font = `11px ${font}`;
      context.textBaseline = 'bottom';
      context.fillText('1', LEFT, TOP - 4);
      context.textAlign = 'right';
      context.fillText(formatNumber(lengthA), right, TOP - 4);
      context.textBaseline = 'top';
      context.textAlign = 'left';
      context.fillText('1', LEFT, BOTTOM + 4);
      context.textAlign = 'right';
      context.fillText(formatNumber(lengthB), right, BOTTOM + 4);
    },
    [pairs, lengthA, lengthB],
  );
  const { canvasRef, style } = useCanvas(HEIGHT, draw);
  const unit = moves.label === 'rows' ? 'row' : 'element';
  const what = moves.moved === 1 ? unit : `${unit}s`;
  return (
    <div data-testid="moves-chart">
      <p className="values-title">
        {formatNumber(moves.moved)} {what}
        {moves.label === 'rows' ? (
          ''
        ) : (
          <>
            {' '}
            of <code>{moves.label}</code>
          </>
        )}{' '}
        in another order
        {moves.matched !== null && ` (of ${formatNumber(moves.matched)} rows in both tables)`}
        {moves.arrays > 1 && ` · the array with the most moves of ${formatNumber(moves.arrays)}`}
      </p>
      <figure className="chart">
        <canvas
          ref={canvasRef}
          style={style}
          role="img"
          aria-label={`${moves.moved} ${what} moved between their position in A and in B`}
        />
        <figcaption className="hint">
          Each line: {unit === 'row' ? 'a row' : 'an element'} from its position in A (top) to its position in B
          (bottom).
          {moves.sampled && ` A sample of ${formatNumber(pairs.length / 2)}.`}
        </figcaption>
      </figure>
    </div>
  );
}
