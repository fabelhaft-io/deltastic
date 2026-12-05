import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { tabKeyTarget } from '../tabs.ts';

export interface AnalysisTab<T extends string> {
  id: T;
  label: string;
  /** rendered only while the tab is shown */
  render: () => ReactNode;
}

interface AnalysisPanelProps<T extends string> {
  tabs: Array<AnalysisTab<T>>;
  current: T;
  onSelect: (id: T) => void;
}

/** The views of a comparison in tabs (ARIA tabs: one tab stop, arrow keys / Home / End switch). */
export function AnalysisPanel<T extends string>({ tabs, current, onSelect }: AnalysisPanelProps<T>) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === current),
  );
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focused = buttons.current.findIndex((button) => button === document.activeElement);
    const to = tabKeyTarget(event, focused >= 0 ? focused : selected, tabs.length);
    const tab = to === null ? undefined : tabs[to];
    if (to === null || !tab) {
      return;
    }
    event.preventDefault();
    buttons.current[to]?.focus();
    onSelect(tab.id);
  };
  const shown = tabs[selected];
  return (
    <section className="analysis" aria-label="Analysis" data-testid="analysis">
      <div className="analysis-tabs" role="tablist" aria-label="Views" onKeyDown={onKeyDown}>
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={(button) => {
              buttons.current[index] = button;
            }}
            id={`analysis-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={index === selected}
            aria-controls="analysis-panel"
            tabIndex={index === selected ? 0 : -1}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        className="analysis-body"
        role="tabpanel"
        id="analysis-panel"
        aria-labelledby={shown ? `analysis-tab-${shown.id}` : undefined}
      >
        {shown?.render()}
      </div>
    </section>
  );
}
