import { useId, useState, type DragEvent } from 'react';
import { formatBytes } from './format.ts';

interface FileSlotProps {
  label: string;
  file: File | null;
  onFile: (file: File) => void;
}

/** One side of the comparison: drop a file onto it or pick one. The file is only referenced, never uploaded. */
export function FileSlot({ label, file, onFile }: FileSlotProps) {
  const inputId = useId();
  const [dragOver, setDragOver] = useState(false);

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragOver(false);
    const dropped = event.dataTransfer.files[0];
    if (dropped) {
      onFile(dropped);
    }
  }

  return (
    <div
      className={dragOver ? 'file-slot drag-over' : 'file-slot'}
      onDragOver={(event) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <label htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        type="file"
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          if (chosen) {
            onFile(chosen);
          }
        }}
      />
      <p className="file-info">
        {file ? `${file.name} · ${formatBytes(file.size)}` : 'Drop a file here or choose one'}
      </p>
    </div>
  );
}
