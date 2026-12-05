import { useCallback, useMemo, useState, type MouseEvent } from 'react';
import type { SchemaNode } from '../../core/analyze/schema.ts';
import { formatNumber } from '../format.ts';
import { fitText, useCanvas, type Draw } from './canvas.ts';

const ROW = 24;
/** Levels drawn below the zoomed path. */
const LEVELS = 8;

type SizeBy = 'values' | 'changes';

interface Rect {
  node: number;
  x: number;
  width: number;
  level: number;
}

interface IcicleProps {
  nodes: SchemaNode[];
  /** the pointer of the selected path (highlighted) */
  selected: string | null;
  onSelect: (pointer: string) => void;
}

/**
 * The structure as an icicle chart: the root on top, each path below its parent, as wide as its values (or its
 * changes); the darker, the more of its values changed. A click zooms in and selects the path's changes; the
 * breadcrumb zooms out.
 */
export function Icicle({ nodes, selected, onSelect }: IcicleProps) {
  const [zoom, setZoom] = useState(0);
  const [sizeBy, setSizeBy] = useState<SizeBy>('values');
  const [hover, setHover] = useState<string | null>(null);

  const children = useMemo(() => {
    const lists: number[][] = nodes.map(() => []);
    nodes.forEach((node, index) => {
      if (node.parent >= 0) {
        lists[node.parent]?.push(index);
      }
    });
    return lists;
  }, [nodes]);

  const levels = useMemo(() => {
    let deepest = 0;
    const base = nodes[zoom]?.depth ?? 0;
    for (const node of nodes) {
      deepest = Math.max(deepest, node.depth - base);
    }
    return Math.min(LEVELS, deepest + 1);
  }, [nodes, zoom]);
  const height = levels * ROW;

  const layout = useCallback(
    (width: number): Rect[] => {
      const weight = (index: number) => {
        const node = nodes[index] as SchemaNode;
        return sizeBy === 'values' ? node.size : node.changes;
      };
      const rects: Rect[] = [];
      const queue: Rect[] = [{ node: zoom, x: 0, width, level: 0 }];
      while (queue.length > 0) {
        const rect = queue.shift() as Rect;
        rects.push(rect);
        if (rect.level + 1 >= levels) {
          continue;
        }
        const list = children[rect.node] ?? [];
        const own = weight(rect.node);
        if (own <= 0) {
          continue;
        }
        let x = rect.x;
        for (const child of list) {
          const width = (weight(child) / own) * rect.width;
          if (width >= 1) {
            queue.push({ node: child, x, width, level: rect.level + 1 });
          }
          x += width;
        }
      }
      return rects;
    },
    [nodes, children, zoom, sizeBy, levels],
  );

  const draw = useCallback<Draw>(
    (context, width, color, font) => {
      context.font = `12px ${font}`;
      context.textBaseline = 'middle';
      // at most 40 % of the brand colour over the surface: a shade, not a solid block; text stays --fg
      const fill = color('--brand');
      for (const rect of layout(width)) {
        const node = nodes[rect.node] as SchemaNode;
        const y = rect.level * ROW;
        const density = node.changes / Math.max(1, node.size);
        const strength = node.changes === 0 ? 0 : 0.08 + 0.32 * Math.sqrt(Math.min(1, density));
        context.fillStyle = color('--surface');
        context.fillRect(rect.x, y, rect.width - 1, ROW - 1);
        if (strength > 0) {
          context.globalAlpha = strength;
          context.fillStyle = fill;
          context.fillRect(rect.x, y, rect.width - 1, ROW - 1);
          context.globalAlpha = 1;
        }
        if (node.pointer === selected) {
          context.strokeStyle = color('--fg');
          context.lineWidth = 2;
          context.strokeRect(rect.x + 1, y + 1, rect.width - 3, ROW - 3);
          context.lineWidth = 1;
        }
        if (rect.width > 24) {
          context.fillStyle = color('--fg');
          context.fillText(fitText(context, node.label, rect.width - 8), rect.x + 4, y + ROW / 2);
        }
      }
    },
    [layout, nodes, selected],
  );
  const { canvasRef, width, style } = useCanvas(height, draw);

  const at = (event: MouseEvent<HTMLCanvasElement>): SchemaNode | null => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const level = Math.floor((event.clientY - box.top) / ROW);
    const rect = layout(width).find((r) => r.level === level && x >= r.x && x < r.x + r.width);
    return rect ? (nodes[rect.node] ?? null) : null;
  };
  const describe = (event: MouseEvent<HTMLCanvasElement>) => {
    const node = at(event);
    setHover(
      node
        ? `${node.display}: ${formatNumber(node.a.count)} in A, ${formatNumber(node.b.count)} in B, ${formatNumber(node.changes)} ${node.changes === 1 ? 'change' : 'changes'}`
        : null,
    );
  };
  const click = (event: MouseEvent<HTMLCanvasElement>) => {
    const node = at(event);
    if (!node) {
      return;
    }
    const index = nodes.indexOf(node);
    // the zoomed path itself zooms out a level
    const target = index === zoom && node.parent >= 0 ? node.parent : index;
    if ((children[target] ?? []).length > 0) {
      setZoom(target);
    }
    onSelect((nodes[target] as SchemaNode).pointer);
  };

  const trail: number[] = [];
  for (let index = zoom; index >= 0; index = nodes[index]?.parent ?? -1) {
    trail.unshift(index);
  }

  return (
    <div className="icicle" data-testid="icicle">
      <div className="chart-toolbar">
        <nav className="breadcrumb" aria-label="Zoomed path">
          <span className="note">Zoom: </span>
          {trail.map((index, i) => {
            const node = nodes[index] as SchemaNode;
            return (
              <span key={index}>
                {i > 0 && <span aria-hidden="true"> › </span>}
                <button
                  type="button"
                  className="link"
                  aria-current={index === zoom ? 'location' : undefined}
                  onClick={() => {
                    setZoom(index);
                    onSelect(node.pointer);
                  }}
                >
                  {node.label}
                </button>
              </span>
            );
          })}
        </nav>
        <span role="group" aria-label="Width by" className="chips">
          <span>Width:</span>
          <button type="button" className="chip" aria-pressed={sizeBy === 'values'} onClick={() => setSizeBy('values')}>
            Values
          </button>
          <button
            type="button"
            className="chip"
            aria-pressed={sizeBy === 'changes'}
            onClick={() => setSizeBy('changes')}
          >
            Changes
          </button>
        </span>
      </div>
      <figure className="chart">
        <canvas
          ref={canvasRef}
          style={style}
          onMouseMove={describe}
          onMouseLeave={() => setHover(null)}
          onClick={click}
          role="img"
          aria-label="The structure of both files as an icicle chart; the Schema tab lists the same paths"
        />
        <figcaption className="hint chart-hover">
          {hover ?? 'Stronger colour: more of the values changed. Click a path to zoom in and list its changes.'}
        </figcaption>
      </figure>
    </div>
  );
}
