import React, { useState } from 'react';
import { BREAK_PATHS } from '../../shared/src/contracts.ts';
import type { DashboardModel, DashboardSession } from './dashboard-state.ts';
import { DEMO_FAILURES, PROVIDER_BACK } from './demo.ts';

export function DemoControls({ model, commands }: { model: DashboardModel; commands?: DashboardSession }) {
  const disabled = !commands || model.pendingCommand !== undefined;
  // The dashboard asks in its own dialog, so the browser's plain confirm box is not shown.
  const [asking, setAsking] = useState(false);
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
      <button type="button" disabled={disabled} onClick={() => setAsking(true)}>
        {model.pendingCommand === 'reset' ? 'Resetting…' : 'Reset demo'}
      </button>
      {asking && (
        <div className="reset-confirm" role="dialog" aria-modal="true" aria-labelledby="reset-confirm-title"
          onClick={({ target, currentTarget }) => { if (target === currentTarget) setAsking(false); }}
          onKeyDown={({ key }) => { if (key === 'Escape') setAsking(false); }}>
          <div className="reset-confirm-card">
            <h2 id="reset-confirm-title">Reset the demo?</h2>
            <p>This clears the incidents, the learned fixes and the owner’s messages. The shop goes back to healthy.</p>
            <div className="reset-confirm-actions">
              <button type="button" onClick={() => setAsking(false)}>Cancel</button>
              <button type="button" className="reset-confirm-yes" autoFocus
                onClick={() => { setAsking(false); void commands?.resetDemo(() => true); }}>Yes, reset</button>
            </div>
          </div>
        </div>
      )}
      {error && <p className="command-error" role="alert">{error}</p>}
    </div>
  );
}
