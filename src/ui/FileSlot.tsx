import { useId, useState, type DragEvent } from 'react';
import { formatBytes, formatNumber } from './format.ts';
import type { Side, SlotState } from './inputs.ts';

interface FileSlotProps {
  label: string;
  side: Side;
  slot: SlotState;
  onChange: (slot: SlotState) => void;
}

/**
 * One side of the comparison, one box for both ways in: paste or type text into it, or drop a file onto it (or
 * choose one). A chosen file replaces the text box until it is removed; the text is kept meanwhile (see
 * `SlotState`). A file is only referenced, never uploaded.
 */
export function FileSlot({ label, side, slot, onChange }: FileSlotProps) {
  const fileInputId = useId();
  const [dragOver, setDragOver] = useState(false);
  const { mode, file, text } = slot;
  const showFile = mode === 'file' && file !== null;

  const chooseFile = (chosen: File) => onChange({ ...slot, mode: 'file', file: chosen });
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

  return (
    <div
      className={`file-slot${dragOver ? ' drag-over' : ''}`}
      data-testid={`slot-${side}`}
      // only file drags are taken over; dragging selected text into the box works as usual
      onDragOver={(event) => {
        if (hasFiles(event)) {
          event.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        setDragOver(false);
        const dropped = event.dataTransfer.files[0];
        if (dropped) {
          event.preventDefault();
          chooseFile(dropped);
        }
      }}
    >
      <div className="slot-header">
        <span className="slot-label">{label}</span>
        <span className="file-info">{showFile ? formatBytes(file.size) : text === '' ? '' : textInfo(text)}</span>
      </div>

      {showFile ? (
        <div className="file-card">
          <span className="name" title={file.name}>
            {file.name}
          </span>
          <button type="button" className="secondary" onClick={() => onChange({ ...slot, mode: 'text', file: null })}>
            Remove file
          </button>
        </div>
      ) : (
        <textarea
          className="paste-area"
          aria-label={label}
          spellCheck={false}
          placeholder="Paste or type text here - or drop a file"
          value={text}
          onChange={(event) => onChange({ ...slot, mode: 'text', text: event.target.value })}
        />
      )}

      <div className="slot-footer">
        <input
          id={fileInputId}
          className="visually-hidden"
          type="file"
          aria-label={`File for side ${side}`}
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            if (chosen) {
              chooseFile(chosen);
            }
            // picking the same file again must fire `change` again
            event.target.value = '';
          }}
        />
        <label htmlFor={fileInputId} className="choose">
          {showFile ? 'Choose another file…' : 'Choose a file…'}
        </label>
        {!showFile && text !== '' && (
          <button type="button" className="link" onClick={() => onChange({ ...slot, text: '' })}>
            Clear text
          </button>
        )}
      </div>
    </div>
  );
}

function textInfo(text: string): string {
  let lines = 1;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
    lines++;
  }
  if (text.endsWith('\n')) {
    lines--;
  }
  return `${formatNumber(lines)} ${lines === 1 ? 'line' : 'lines'} · ${formatBytes(new Blob([text]).size)}`;
}
