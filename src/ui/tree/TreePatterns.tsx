import { useEffect, useState } from 'react';
import { describeFinding, type PatternGroup } from '../../core/analyze/patterns.ts';
import { formatNumber } from '../format.ts';
import { ignorable, messageOf } from '../text/requests.ts';
import { SIGNS } from './kinds.ts';

/** Groups shown before "Show all". */
const FIRST_GROUPS = 8;
const MAX_GROUPS = 500;

interface TreePatternsProps {
  /** the groups, largest first (at most `limit`) */
  load: (limit: number) => Promise<{ groups: PatternGroup[] }>;
  /** what the groups are, after the heading */
  note: string;
  /** the group the change list is filtered to */
  selected: PatternGroup | null;
  onSelect: (group: PatternGroup) => void;
  /** only the groups under a chosen path, with what they are filtered to */
  filter?: { label: string; visible: (group: PatternGroup) => boolean } | null;
}

/**
 * What the changes have in common: grouped by path (array indices as `[*]`) or table column, with what each group's
 * changes share ("all +5.0 %"). Only groups of two or more; a click shows the group's changes in the list.
 */
export function TreePatterns({ load, note, selected, onSelect, filter = null }: TreePatternsProps) {
  const [groups, setGroups] = useState<PatternGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    load(MAX_GROUPS)
      .then(({ groups: all }) => setGroups(all.filter((group) => group.count > 1)))
      .catch((reason: unknown) => {
        if (!ignorable(reason)) {
          setError(messageOf(reason));
        }
      });
    // loaded once per result: the component is keyed by the comparison
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) {
    return <p className="error">{error}</p>;
  }
  if (!groups || groups.length === 0) {
    return null;
  }
  const listed = filter ? groups.filter(filter.visible) : groups;
  const shown = showAll ? listed : listed.slice(0, FIRST_GROUPS);
  return (
    <section className="tree-patterns" aria-label="Patterns" data-testid="tree-patterns">
      <header>
        <h3>Patterns</h3>
        <span className="note">
          {filter ? (
            <>
              at and below <code>{filter.label}</code>
            </>
          ) : (
            note
          )}
        </span>
      </header>
      {listed.length === 0 && <p className="hint">No pattern of two or more changes here.</p>}
      {shown.length > 0 && (
        <ul>
          {shown.map((group) => (
            <li key={group.id}>
              <button
                type="button"
                className={`pattern ${group.kind}`}
                aria-pressed={selected?.id === group.id}
                title="Show these changes in the list"
                onClick={() => onSelect(group)}
              >
                <span className="count">{formatNumber(group.count)}</span>
                <span className={`kind ${group.kind}`}>
                  {SIGNS[group.kind]} {group.kind}
                </span>
                <span className="path">{group.display}</span>
                <span className="findings">
                  {group.findings.length === 0
                    ? ''
                    : group.findings.map((finding) => describeFinding(finding, group.count)).join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {listed.length > FIRST_GROUPS && (
        <button type="button" className="link" onClick={() => setShowAll((all) => !all)}>
          {showAll ? 'Show fewer' : `Show all ${formatNumber(listed.length)} patterns`}
        </button>
      )}
    </section>
  );
}
