import type { TextDiffOptions, WhitespaceMode } from '../core/diff/text/compare.ts';
import type { TextFormat } from '../core/formats/detect.ts';
import type { CsvLayout } from '../core/reformat/csv.ts';
import type { ReformatMode, ReformatSettings } from '../core/reformat/prepare.ts';
import type { Indent } from '../core/reformat/output.ts';
import { useState } from 'react';
import { formatArrayRules, parseArrayRules, parseIgnorePaths, type TreeDiffOptions } from '../core/normalize/tree.ts';
import type { XmlNamespaces } from '../core/formats/xml/parse.ts';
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
  const { structure } = settings;
  const setStructure = (next: Partial<TreeDiffOptions>) =>
    onChange({ ...settings, structure: { ...structure, options: { ...structure.options, ...next } } });
  const structureOff = !structure.enabled;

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
        <legend>Reformat (JSON, XML, CSV)</legend>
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
            <option value="csv">CSV / TSV</option>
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
            disabled={reformatOff || (reformat.format !== 'auto' && reformat.format !== 'xml')}
            onChange={(event) => setReformat({ attributesPerLine: event.target.checked })}
          />{' '}
          XML: one attribute per line
        </label>
        <label>
          CSV{' '}
          <select
            value={reformat.csvLayout}
            disabled={reformatOff || (reformat.format !== 'auto' && reformat.format !== 'csv')}
            onChange={(event) => setReformat({ csvLayout: event.target.value as CsvLayout })}
          >
            <option value="records">one record per line</option>
            <option value="aligned">aligned columns</option>
            <option value="fields">one field per line</option>
          </select>
        </label>
      </fieldset>

      <fieldset className="options" data-testid="structure-options">
        <legend>Structure (JSON, XML)</legend>
        <label>
          Compare{' '}
          <select
            value={structure.enabled ? 'structure' : 'text'}
            onChange={(event) =>
              onChange({ ...settings, structure: { ...structure, enabled: event.target.value === 'structure' } })
            }
          >
            <option value="structure">by structure</option>
            <option value="text">as text</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={structure.options.ignoreKeyCase}
            disabled={structureOff}
            onChange={(event) => setStructure({ ignoreKeyCase: event.target.checked })}
          />{' '}
          Ignore key case
        </label>
        <label>
          <input
            type="checkbox"
            checked={structure.options.emptyIsMissing}
            disabled={structureOff}
            onChange={(event) => setStructure({ emptyIsMissing: event.target.checked })}
          />{' '}
          Empty = missing
        </label>
        <label title="Arrays (XML: repeated elements) are compared regardless of the order of their elements">
          <input
            type="checkbox"
            checked={structure.options.ignoreOrder}
            disabled={structureOff}
            onChange={(event) => setStructure({ ignoreOrder: event.target.checked })}
          />{' '}
          Ignore order
        </label>
        <label>
          XML namespaces{' '}
          <select
            value={structure.xmlNamespaces}
            disabled={structureOff}
            onChange={(event) =>
              onChange({ ...settings, structure: { ...structure, xmlNamespaces: event.target.value as XmlNamespaces } })
            }
          >
            <option value="keep">keep prefixes</option>
            <option value="strip">strip</option>
          </select>
        </label>
        <TextOption
          label="Ignore"
          placeholder="/meta/updated, /items/*/etag"
          title="JSON Pointers to leave out (XML: /catalog/book/*/@updated), separated by commas; * matches any key or index"
          disabled={structureOff}
          value={structure.options.ignorePaths.join(', ')}
          parse={(text) => {
            const { paths, error } = parseIgnorePaths(text);
            return error ?? (() => setStructure({ ignorePaths: paths }));
          }}
        />
        <TextOption
          label="Arrays"
          placeholder="/items by id; /tags as set"
          title={
            'How arrays are matched, separated by ";": "/path by <key>" (objects with the same key), ' +
            '"/path as set" (order ignored), "/path by position" (the default)'
          }
          disabled={structureOff}
          value={formatArrayRules(structure.options.arrays)}
          parse={(text) => {
            const { rules, error } = parseArrayRules(text);
            return error ?? (() => setStructure({ arrays: rules }));
          }}
        />
      </fieldset>
    </div>
  );
}

interface TextOptionProps {
  label: string;
  placeholder: string;
  title: string;
  disabled: boolean;
  value: string;
  /** an error message, or the function that applies the text */
  parse: (text: string) => string | (() => void);
}

/** A text option applied on Enter or when leaving the field, if it parses; otherwise the problem is shown. */
function TextOption({ label, placeholder, title, disabled, value, parse }: TextOptionProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const apply = () => {
    if (draft === null || draft === value) {
      setDraft(null);
      setError(null);
      return;
    }
    const result = parse(draft);
    if (typeof result === 'string') {
      setError(result);
    } else {
      setError(null);
      setDraft(null);
      result();
    }
  };
  return (
    <label className="text-option">
      {label}{' '}
      <input
        type="text"
        value={draft ?? value}
        placeholder={placeholder}
        title={title}
        disabled={disabled}
        spellCheck={false}
        aria-invalid={error !== null}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={apply}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            apply();
          } else if (event.key === 'Escape') {
            setDraft(null);
            setError(null);
          }
        }}
      />
      {error && (
        <span className="option-error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

function parseIndent(value: string): Indent {
  return value === 'tab' ? 'tab' : value === '4' ? 4 : 2;
}
