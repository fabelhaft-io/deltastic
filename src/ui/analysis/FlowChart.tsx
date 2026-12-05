import { useCallback, useMemo, useState, type MouseEvent } from 'react';
import { formatNumber } from '../format.ts';
import { fitText, useCanvas, type Draw } from './canvas.ts';

type Flow = { a: string; b: string; count: number };

const NODE = 8;
const GAP = 4;
const ROW = 22;

interface Box {
  value: string;
  count: number;
  y: number;
  height: number;
}

/** Stacks the distinct values of one side, largest first, `scale` pixels per change. */
function stack(flows: Flow[], side: 'a' | 'b', scale: number): Map<string, Box> {
  const totals = new Map<string, number>();
  for (const flow of flows) {
    totals.set(flow[side], (totals.get(flow[side]) ?? 0) + flow.count);
  }
  const boxes = new Map<string, Box>();
  let y = 0;
  for (const [value, count] of [...totals].sort((x, z) => z[1] - x[1])) {
    const height = Math.max(2, count * scale);
    boxes.set(value, { value, count, y, height });
    y += height + GAP;
  }
  return boxes;
}

/** Where the value columns are: labels left of the old values and right of the new ones. */
function geometry(width: number) {
  const label = Math.min(220, Math.floor(width * 0.28));
  return { x0: label + 6, x1: width - label - 6 - NODE, label };
}

/**
 * The flows from old to new values (a Sankey diagram): old values on the left, new ones on the right, a band per
 * pair as wide as its number of changes. "toys → games 5,000 times" at a glance.
 */
export function FlowChart({ flows, other }: { flows: Flow[]; other: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const total = flows.reduce((sum, flow) => sum + flow.count, 0);
  const values = Math.max(new Set(flows.map((flow) => flow.a)).size, new Set(flows.map((flow) => flow.b)).size);
  const height = Math.min(360, Math.max(120, values * ROW));
  const layout = useMemo(() => {
    const scale = (height - (values - 1) * GAP) / Math.max(1, total);
    return { left: stack(flows, 'a', scale), right: stack(flows, 'b', scale), scale };
  }, [flows, height, values, total]);

  const draw = useCallback<Draw>(
    (context, width, color, font) => {
      const { x0, x1, label } = geometry(width);
      const used = { a: new Map<string, number>(), b: new Map<string, number>() };
      context.fillStyle = color('--accent');
      context.globalAlpha = 0.3;
      for (const flow of flows) {
        const from = layout.left.get(flow.a) as Box;
        const to = layout.right.get(flow.b) as Box;
        const band = Math.max(1, flow.count * layout.scale);
        const y0 = from.y + (used.a.get(flow.a) ?? 0);
        const y1 = to.y + (used.b.get(flow.b) ?? 0);
        used.a.set(flow.a, (used.a.get(flow.a) ?? 0) + band);
        used.b.set(flow.b, (used.b.get(flow.b) ?? 0) + band);
        const middle = (x0 + NODE + x1) / 2;
        context.beginPath();
        context.moveTo(x0 + NODE, y0);
        context.bezierCurveTo(middle, y0, middle, y1, x1, y1);
        context.lineTo(x1, y1 + band);
        context.bezierCurveTo(middle, y1 + band, middle, y0 + band, x0 + NODE, y0 + band);
        context.closePath();
        context.fill();
      }
      context.globalAlpha = 1;
      context.font = `12px ${font}`;
      context.textBaseline = 'middle';
      for (const box of layout.left.values()) {
        context.fillStyle = color('--changed-a');
        context.fillRect(x0, box.y, NODE, box.height);
        context.fillStyle = color('--fg');
        context.textAlign = 'right';
        context.fillText(fitText(context, box.value, label), x0 - 6, box.y + box.height / 2);
      }
      for (const box of layout.right.values()) {
        context.fillStyle = color('--changed-b');
        context.fillRect(x1, box.y, NODE, box.height);
        context.fillStyle = color('--fg');
        context.textAlign = 'left';
        context.fillText(fitText(context, box.value, label), x1 + NODE + 6, box.y + box.height / 2);
      }
    },
    [flows, layout],
  );
  const { canvasRef, width, style } = useCanvas(height, draw);

  const describe = (event: MouseEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const { x0, x1 } = geometry(width);
    const side = x < (x0 + x1) / 2 ? layout.left : layout.right;
    for (const value of side.values()) {
      if (y >= value.y && y <= value.y + value.height) {
        setHover(`${value.value}: ${formatNumber(value.count)} ${value.count === 1 ? 'change' : 'changes'}`);
        return;
      }
    }
    setHover(null);
  };

  return (
    <figure className="chart">
      <canvas
        ref={canvasRef}
        style={style}
        onMouseMove={describe}
        onMouseLeave={() => setHover(null)}
        role="img"
        aria-label="Old values on the left flowing to new values on the right"
      />
      <figcaption className="hint chart-hover">
        {hover ??
          `Old values (A) on the left, new ones (B) on the right${other > 0 ? `; ${formatNumber(other)} changes in smaller flows are left out` : ''}.`}
      </figcaption>
      <details className="chart-table">
        <summary>As a table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Old (A)</th>
              <th scope="col">New (B)</th>
              <th scope="col">Changes</th>
            </tr>
          </thead>
          <tbody>
            {flows.map((flow) => (
              <tr key={`${flow.a}\u0000${flow.b}`}>
                <td>{flow.a}</td>
                <td>{flow.b}</td>
                <td className="number">{formatNumber(flow.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
