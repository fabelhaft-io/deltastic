import { useEffect, useState } from 'react';
import type { RowLine } from '../../core/diff/text/layout.ts';
import { RequestError, type WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { formatNumber } from '../format.ts';

/** The line(s) of a clicked row, by index in A and B. */
export interface Selection {
  a: number | null;
  b: number | null;
}

interface LineDetailProps {
  client: WorkerClient<DeltasticRequests>;
  selection: Selection;
  onClose: () => void;
}

/** The full text of the selected line(s), wrapped, with the word diff - for lines too long for a row. */
export function LineDetail({ client, selection, onClose }: LineDetailProps) {
  const [detail, setDetail] = useState<{ a: RowLine | null; b: RowLine | null } | null>(null);

  useEffect(() => {
    let active = true;
    client
      .request('lineDetail', selection, { key: 'lineDetail' })
      .then((result) => active && setDetail(result))
      .catch((reason: unknown) => {
        if (!(reason instanceof RequestError && (reason.code === 'superseded' || reason.code === 'cancelled'))) {
          throw reason;
        }
      });
    return () => {
      active = false;
    };
  }, [client, selection]);

  return (
    <section className="line-detail" aria-label="Selected line" data-testid="line-detail">
      <header>
        <h3>Selected line</h3>
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </header>
      {detail && (
        <div className="detail-sides">
          <DetailSide label="A" line={detail.a} />
          <DetailSide label="B" line={detail.b} />
        </div>
      )}
    </section>
  );
}

function DetailSide({ label, line }: { label: string; line: RowLine | null }) {
  return (
    <div className="detail-side">
      <h4>
        {label}
        {line ? `, line ${formatNumber(line.index + 1)}` : ' - no line'}
      </h4>
      {line && (
        <pre>
          {line.parts
            ? line.parts.map((part, i) =>
                part.changed ? (
                  <mark key={i} className={`word side-${label.toLowerCase()}`}>
                    {part.text}
                  </mark>
                ) : (
                  <span key={i}>{part.text}</span>
                ),
              )
            : line.text}
        </pre>
      )}
      {line && line.cut > 0 && <p className="note">… {formatNumber(line.cut)} more characters not shown.</p>}
    </div>
  );
}
