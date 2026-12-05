import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { TableHeatmap as Heatmap } from '../../core/analyze/table.ts';
import type { TableColumnInfo } from '../../core/diff/table/view.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { formatNumber } from '../format.ts';
import { ignorable, messageOf } from '../text/requests.ts';
import { useColorScheme } from '../useColorScheme.ts';
import { bucketRows, heatmapColumnWidth } from './heatmapLayout.ts';

/** Row buckets requested: one per two pixels of height. */
const BUCKETS = 80;
const BUCKET_HEIGHT = 2;
/** The strips for removed / added rows, left of the cells. */
const STRIP = 6;
const GAP = 4;
/** The canvas border (left + right). */
const BORDER = 2;

interface TableHeatmapProps {
  client: WorkerClient<DeltasticRequests>;
  columns: TableColumnInfo[];
  /** the merged rows (B's rows and the removed ones): the last bucket holds fewer than the others */
  rows: number;
  /** a click on a column: its changes */
  onSelectColumn: (name: string) => void;
}

/**
 * Where the changes are: the merged rows from top to bottom (downsampled into buckets), one column per table
 * column, darker where more cells changed; the strips on the left show removed (red) and added (blue) rows.
 */
export function TableHeatmap({ client, columns, rows: mergedRows, onSelectColumn }: TableHeatmapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const [heatmap, setHeatmap] = useState<Heatmap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => {
    client
      .request('tableHeatmap', { buckets: BUCKETS })
      .then(setHeatmap)
      .catch((reason: unknown) => {
        if (!ignorable(reason)) {
          setError(messageOf(reason));
        }
      });
  }, [client]);

  // the width the frame offers (a phone: less than the 720 px the columns share at most)
  const shown = heatmap !== null && heatmap.buckets > 0;
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) {
      return;
    }
    const observer = new ResizeObserver(() => setAvailable(frame.clientWidth));
    observer.observe(frame);
    return () => observer.disconnect();
  }, [shown]);

  const left = 2 * STRIP + GAP;
  const columnWidth = heatmap
    ? heatmapColumnWidth(heatmap.columns, available > 0 ? Math.max(1, available - left - BORDER) : 0)
    : 0;
  const width = heatmap ? left + heatmap.columns * columnWidth : 0;
  const height = heatmap ? heatmap.buckets * BUCKET_HEIGHT : 0;
  const overflows = available > 0 && width + BORDER > available;

  // redraw with the other colours when the system switches light / dark
  const scheme = useColorScheme();
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !heatmap) {
      return;
    }
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const style = getComputedStyle(canvas);
    const color = (name: string) => style.getPropertyValue(name).trim();
    context.fillStyle = color('--surface');
    context.fillRect(0, 0, width, height);
    const { buckets, rowsPerBucket, changed, added, removed } = heatmap;
    for (let bucket = 0; bucket < buckets; bucket++) {
      const y = bucket * BUCKET_HEIGHT;
      const rows = rowsPerBucket;
      const strip = (count: number, x: number, fill: string) => {
        if (count > 0) {
          context.globalAlpha = 0.3 + 0.7 * Math.min(1, count / rows);
          context.fillStyle = fill;
          context.fillRect(x, y, STRIP, BUCKET_HEIGHT);
        }
      };
      strip(removed[bucket] ?? 0, 0, color('--changed-a'));
      strip(added[bucket] ?? 0, STRIP, color('--changed-b'));
      context.fillStyle = color('--accent');
      for (let column = 0; column < heatmap.columns; column++) {
        const count = changed[bucket * heatmap.columns + column] ?? 0;
        if (count > 0) {
          context.globalAlpha = 0.25 + 0.75 * Math.min(1, count / rows);
          context.fillRect(left + column * columnWidth, y, Math.max(1, columnWidth - 1), BUCKET_HEIGHT);
        }
      }
      context.globalAlpha = 1;
    }
  }, [heatmap, width, height, left, columnWidth, scheme]);

  if (error) {
    return <p className="error">{error}</p>;
  }
  if (!heatmap || heatmap.buckets === 0) {
    return null;
  }

  const columnAt = (event: MouseEvent<HTMLCanvasElement>): TableColumnInfo | null => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    return x < left ? null : (columns[Math.floor((x - left) / columnWidth)] ?? null);
  };
  const click = (event: MouseEvent<HTMLCanvasElement>) => {
    const column = columnAt(event);
    if (column) {
      onSelectColumn(column.name);
    }
  };
  const describe = (event: MouseEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const bucket = Math.min(heatmap.buckets - 1, Math.max(0, Math.floor((event.clientY - box.top) / BUCKET_HEIGHT)));
    const { first, last } = bucketRows(bucket, heatmap.rowsPerBucket, heatmap.buckets, mergedRows);
    const rows = first === last ? `row ${formatNumber(first)}` : `rows ${formatNumber(first)}–${formatNumber(last)}`;
    if (x < left) {
      const removed = heatmap.removed[bucket] ?? 0;
      const added = heatmap.added[bucket] ?? 0;
      setHover(`${rows}: ${formatNumber(removed)} removed, ${formatNumber(added)} added`);
      return;
    }
    const column = Math.floor((x - left) / columnWidth);
    const info = columns[column];
    if (info) {
      const count = heatmap.changed[bucket * heatmap.columns + column] ?? 0;
      setHover(`${rows} · ${info.name}: ${formatNumber(count)} changed ${count === 1 ? 'cell' : 'cells'}`);
    }
  };

  return (
    <section className="table-heatmap" aria-label="Where the changes are" data-testid="table-heatmap">
      <header>
        <h3>Heatmap</h3>
        <span className="note">
          rows top to bottom, one stripe per column; the strips on the left: removed and added rows
        </span>
      </header>
      {/* its own scroll region if even 2 px per column are too wide (CLAUDE.md, "Layout": no page scrolls sideways) */}
      <div
        className="heatmap-frame"
        ref={frameRef}
        tabIndex={overflows ? 0 : undefined}
        aria-label={overflows ? 'Heatmap: arrow keys scroll sideways' : undefined}
        role={overflows ? 'group' : undefined}
        data-testid="heatmap-frame"
      >
        <canvas
          ref={canvasRef}
          style={{ width, height }}
          onMouseMove={describe}
          onMouseLeave={() => setHover(null)}
          onClick={click}
          role="img"
          aria-label="Changed cells per region of the table"
        />
      </div>
      <p className="hint heatmap-hover">
        {hover ?? 'Point at the heatmap to see the rows and column; click a column to list its changes.'}
      </p>
    </section>
  );
}
