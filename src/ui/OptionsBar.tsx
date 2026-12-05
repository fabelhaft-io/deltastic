import type { TextDiffOptions, WhitespaceMode } from '../core/diff/text/compare.ts';
import type { TextFormat } from '../core/formats/detect.ts';
import type { CsvLayout } from '../core/reformat/csv.ts';
import type { ReformatMode, ReformatSettings } from '../core/reformat/prepare.ts';
import type { Indent } from '../core/reformat/output.ts';
import { useId, useState } from 'react';
import { formatArrayRules, parseArrayRules, parseIgnorePaths, type TreeDiffOptions } from '../core/normalize/tree.ts';
import type { XmlNamespaces } from '../core/formats/xml/parse.ts';
import type { HeaderSetting } from '../core/formats/csv/table.ts';
import type { TableDiffOptions } from '../core/diff/table/diff.ts';
import type { CompareSettings } from './useComparison.ts';

interface OptionsBarProps {
  settings: CompareSettings;
  onChange: (settings: CompareSettings) => void;
}

export function OptionsBar({ settings, onChange }: OptionsBarProps) {
  const compareHint = useId();
  const { options, reformat } = settings;
  const setOptions = (next: Partial<TextDiffOptions>) => onChange({ ...settings, options: { ...options, ...next } });
  const setReformat = (next: Partial<ReformatSettings>) =>
    onChange({ ...settings, reformat: { ...reformat, ...next } });
  const reformatOff = reformat.mode === 'off';
  const { structure } = settings;
  const setStructure = (next: Partial<TreeDiffOptions>) =>
    onChange({ ...settings, structure: { ...structure, options: { ...structure.options, ...next } } });
  const structureOff = !structure.enabled;
  const { table } = structure;
  const setTable = (next: Partial<TableDiffOptions>) =>
    onChange({ ...settings, structure: { ...structure, table: { ...table, options: { ...table.options, ...next } } } });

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
        {/* also what the structure comparison reads the files as: enabled while either uses it */}
        <label title="What both files are - detected from their names and contents, or chosen here. Reformat and the comparison by structure both read the files as this format.">
          Format{' '}
          <select
            value={reformat.format}
            disabled={reformatOff && structureOff}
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
        <legend>Structure (JSON, XML, CSV, Excel)</legend>
        {/* the setting that decides most about the result: marked in the accent, with what it means beside it */}
        <label className="key-setting">
          Compare{' '}
          <select
            aria-describedby={compareHint}
            value={structure.enabled ? 'structure' : 'text'}
            onChange={(event) =>
              onChange({ ...settings, structure: { ...structure, enabled: event.target.value === 'structure' } })
            }
          >
            <option value="structure">by structure</option>
            <option value="text">as text</option>
          </select>
        </label>
        <p id={compareHint} className="key-setting-hint">
          Important - set it to fit your data: <strong>by structure</strong> compares keys, elements, rows and cells
          (formatting doesn&apos;t count); <strong>as text</strong> compares the lines as written.
        </p>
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

      <fieldset className="options" data-testid="table-options">
        <legend>Tables (CSV, Excel)</legend>
        <label>
          Header row{' '}
          <select
            value={table.header}
            disabled={structureOff}
            onChange={(event) =>
              onChange({
                ...settings,
                structure: { ...structure, table: { ...table, header: event.target.value as HeaderSetting } },
              })
            }
          >
            <option value="auto">detect</option>
            <option value="yes">first row</option>
            <option value="no">none</option>
          </select>
        </label>
        <TextOption
          label="Key columns"
          placeholder="sku, store"
          title="Columns that identify a row, separated by commas: rows are matched by them, their order doesn't count. Empty: rows are compared by position."
          disabled={structureOff}
          value={table.options.keyColumns.join(', ')}
          parse={(text) => () => setTable({ keyColumns: columnList(text) })}
        />
        <TextOption
          label="Ignore columns"
          placeholder="updated_at"
          title="Columns left out of the comparison, separated by commas"
          disabled={structureOff}
          value={table.options.ignoreColumns.join(', ')}
          parse={(text) => () => setTable({ ignoreColumns: columnList(text) })}
        />
        <label>
          <input
            type="checkbox"
            checked={table.options.ignoreCase}
            disabled={structureOff}
            onChange={(event) => setTable({ ignoreCase: event.target.checked })}
          />{' '}
          Ignore case
        </label>
        <label title="Spaces at the start and end of a value don't count">
          <input
            type="checkbox"
            checked={table.options.trimWhitespace}
            disabled={structureOff}
            onChange={(event) => setTable({ trimWhitespace: event.target.checked })}
          />{' '}
          Trim spaces
        </label>
        <label title="Excel: compare the formulas of cells that have one (=SUM(B2:B9)) instead of their values - also as text">
          <input
            type="checkbox"
            checked={table.formulas}
            onChange={(event) =>
              onChange({
                ...settings,
                structure: { ...structure, table: { ...table, formulas: event.target.checked } },
              })
            }
          />{' '}
          Formulas
        </label>
      </fieldset>
    </div>
  );
}

/** Column names separated by commas. */
function columnList(text: string): string[] {
  return text
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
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
