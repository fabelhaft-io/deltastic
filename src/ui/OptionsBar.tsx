import type { TextDiffOptions, WhitespaceMode } from '../core/diff/text/compare.ts';

interface OptionsBarProps {
  options: TextDiffOptions;
  onChange: (options: TextDiffOptions) => void;
}

export function OptionsBar({ options, onChange }: OptionsBarProps) {
  return (
    <fieldset className="options">
      <legend>Compare options</legend>
      <label>
        Whitespace{' '}
        <select
          value={options.whitespace}
          onChange={(event) => onChange({ ...options, whitespace: event.target.value as WhitespaceMode })}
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
          onChange={(event) => onChange({ ...options, ignoreCase: event.target.checked })}
        />{' '}
        Ignore case
      </label>
      <label>
        <input
          type="checkbox"
          checked={options.ignoreLineEndings}
          onChange={(event) => onChange({ ...options, ignoreLineEndings: event.target.checked })}
        />{' '}
        Ignore line endings
      </label>
    </fieldset>
  );
}
