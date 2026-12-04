import type { TextDiffOptions, WhitespaceMode } from '../core/diff/text/compare.ts';
import type { TextFormat } from '../core/formats/detect.ts';
import type { ReformatMode, ReformatSettings } from '../core/reformat/prepare.ts';
import type { Indent } from '../core/reformat/output.ts';
import type { CompareSettings } from './useComparison.ts';

interface OptionsBarProps {
  settings: CompareSettings;
  onChange: (settings: CompareSettings) => void;
}

export function OptionsBar({ settings, onChange }: OptionsBarProps) {
  const { options, reformat } = settings;
  const setOptions = (next: Partial<TextDiffOptions>) => onChange({ ...settings, options: { ...options, ...next } });
  const setReformat = (next: Partial<ReformatSettings>) =>
    onChange({ ...settings, reformat: { ...reformat, ...next } });
  const reformatOff = reformat.mode === 'off';

  return (
    <div className="options-bar">
      <fieldset className="options">
        <legend>Compare options</legend>
        <label>
          Whitespace{' '}
          <select
            value={options.whitespace}
            onChange={(event) => setOptions({ whitespace: event.target.value as WhitespaceMode })}
          >
            <option value="exact">counts</option>
            <option value="trailing">ignore at line ends</option>
            <option value="all">ignore all</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={options.ignoreCase}
            onChange={(event) => setOptions({ ignoreCase: event.target.checked })}
          />{' '}
          Ignore case
        </label>
        <label>
          <input
            type="checkbox"
            checked={options.ignoreLineEndings}
            onChange={(event) => setOptions({ ignoreLineEndings: event.target.checked })}
          />{' '}
          Ignore line endings
        </label>
      </fieldset>

      <fieldset className="options" data-testid="reformat-options">
        <legend>Reformat (JSON, XML)</legend>
        <label>
          Reformat{' '}
          <select value={reformat.mode} onChange={(event) => setReformat({ mode: event.target.value as ReformatMode })}>
            <option value="auto">if minified</option>
            <option value="pretty">pretty-print</option>
            <option value="canonical">canonical (sorted)</option>
            <option value="off">off</option>
          </select>
        </label>
        <label>
          Format{' '}
          <select
            value={reformat.format}
            disabled={reformatOff}
            onChange={(event) => setReformat({ format: event.target.value as 'auto' | TextFormat })}
          >
            <option value="auto">detect</option>
            <option value="json">JSON</option>
            <option value="json5">JSON5</option>
            <option value="xml">XML</option>
          </select>
        </label>
        <label>
          Indent{' '}
          <select
            value={String(reformat.indent)}
            disabled={reformatOff}
            onChange={(event) => setReformat({ indent: parseIndent(event.target.value) })}
          >
            <option value="2">2 spaces</option>
            <option value="4">4 spaces</option>
            <option value="tab">tab</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={reformat.attributesPerLine}
            disabled={reformatOff || reformat.format === 'json' || reformat.format === 'json5'}
            onChange={(event) => setReformat({ attributesPerLine: event.target.checked })}
          />{' '}
          XML: one attribute per line
        </label>
      </fieldset>
    </div>
  );
}

function parseIndent(value: string): Indent {
  return value === 'tab' ? 'tab' : value === '4' ? 4 : 2;
}
