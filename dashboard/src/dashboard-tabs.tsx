import React, { useEffect, type KeyboardEvent } from 'react';
import type { DashboardModel, DashboardSession } from './dashboard-state.ts';
import { AuditLog, HowWeBuilt, Learning, Reports, TrustLadder } from './tab-panels.tsx';

const tabs = [
  { id: 'timeline', label: 'Timeline' },
  { id: 'trust', label: 'Trust ladder', panel: TrustLadder },
  { id: 'learning', label: 'Learning', panel: Learning },
  { id: 'audit', label: 'Audit log', panel: AuditLog },
  { id: 'reports', label: 'Reports', panel: Reports },
  { id: 'build', label: 'How we built', panel: HowWeBuilt },
] as const;

export type DashboardTab = typeof tabs[number]['id'];

interface TabBarProps {
  active: DashboardTab;
  select: (tab: DashboardTab) => void;
}

export function DashboardTabs({ active, select }: TabBarProps) {
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
      case 'ArrowRight': next = (index + 1) % tabs.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
    select(tabs[next].id);
  }

  return (
    <div className="dashboard-tabs" role="tablist" aria-label="Dashboard views">
      {tabs.map(({ id, label }, index) => (
        <button type="button" role="tab" key={id} id={`tab-${id}`} aria-controls={`panel-${id}`}
          aria-selected={active === id} tabIndex={active === id ? 0 : -1}
          onClick={() => select(id)} onKeyDown={(event) => move(event, index)}>{label}</button>
      ))}
    </div>
  );
}

interface TabPanelProps {
  model: DashboardModel;
  commands?: DashboardSession;
  active: DashboardTab;
}

export function DashboardTabPanels({ model, commands, active }: TabPanelProps) {
  useEffect(() => {
    if (active === 'audit') void commands?.refreshAudit();
  }, [active, commands, model.incidents]);

  return (
    <>
      {tabs.map((tab) => {
        if (!('panel' in tab)) return null;
        const { id, panel: Panel } = tab;
        return (
          <section className="pane tab-panel" role="tabpanel" key={id} id={`panel-${id}`} aria-labelledby={`tab-${id}`}
            hidden={active !== id} tabIndex={0}>
            <Panel model={model} commands={commands} />
          </section>
        );
      })}
    </>
  );
}
