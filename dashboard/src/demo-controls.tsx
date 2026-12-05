import React from 'react';
import { BREAK_PATHS } from '../../shared/src/contracts.ts';
import type { DashboardModel, DashboardSession } from './dashboard-state.ts';
import { DEMO_FAILURES, PROVIDER_BACK } from './demo.ts';

export function DemoControls({ model, commands }: { model: DashboardModel; commands?: DashboardSession }) {
  const disabled = !commands || model.pendingCommand !== undefined;
  const error = model.commandError === 'break' ? 'Could not start the failure.'
    : model.commandError === 'reset' ? 'Could not reset the demo.' : undefined;

  return (
    <div className="demo-controls">
      <details className="break-drawer">
        <summary>Break it</summary>
        <div className="break-options">
          {DEMO_FAILURES.map((failure) => {
            const { label, path } = failure.path === BREAK_PATHS.provider_down && model.providerDown
              ? PROVIDER_BACK : failure;
            return (
              <button type="button" disabled={disabled} key={failure.path} onClick={() => void commands?.breakShop(path)}>{label}</button>
            );
          })}
        </div>
      </details>
      <button type="button" disabled={disabled} onClick={() => void commands?.resetDemo()}>
        {model.pendingCommand === 'reset' ? 'Resetting…' : 'Reset demo'}
      </button>
      {error && <p className="command-error" role="alert">{error}</p>}
    </div>
  );
}
