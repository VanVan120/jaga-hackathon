import React, { useEffect, useRef } from 'react';
import { APPROVAL_DECISIONS, OWNER_LANGUAGES } from '../../shared/src/contracts.ts';
import { BUTTON_COPY, OWNER_ERROR_COPY } from '../../shared/src/copy.ts';
import type { DashboardModel, DashboardSession } from './dashboard-state.ts';

const languageLabels = { en: 'EN', ms: 'BM', zh: '中文' } as const;

export function OwnerPhone({ model, commands }: { model: DashboardModel; commands?: DashboardSession }) {
  const { owner, pendingCommand, commandError } = model;
  const disabled = !commands || pendingCommand !== undefined;
  const error = commandError === 'language' || commandError === 'decision'
    ? OWNER_ERROR_COPY[commandError][owner.language] : undefined;
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [owner.messages, owner.language]);

  return (
    <aside className="pane owner-pane" aria-labelledby="owner-title">
      <h2 className="pane-title" id="owner-title">Owner’s phone</h2>
      <div className="phone">
        <div className="phone-header">
          <strong>Baiki</strong>
          <div className="language-buttons" role="group" aria-label="Owner language">
            {OWNER_LANGUAGES.map((language) => (
              <button type="button" key={language} disabled={disabled} aria-pressed={owner.language === language}
                onClick={() => void commands?.selectLanguage(language)}>{languageLabels[language]}</button>
            ))}
          </div>
        </div>
        <div ref={log} className="phone-log" role="log" aria-label="Owner messages" lang={owner.language}>
          {owner.messages.map(({ id, text }) => (
            <div className="chat-bubble" key={id}>
              <strong>Baiki</strong>
              <p>{text[owner.language]}</p>
            </div>
          ))}
        </div>
        {owner.approvals.map(({ id }) => (
          <div className="approval-buttons" role="group" aria-label="Owner decision" key={id}>
            {APPROVAL_DECISIONS.map((decision) => (
              <button type="button" key={decision} disabled={disabled} data-decision={decision}
                onClick={() => void commands?.answerApproval(id, decision)}>{BUTTON_COPY[decision][owner.language]}</button>
            ))}
          </div>
        ))}
        {error && <p className="command-error" role="alert" lang={owner.language}>{error}</p>}
      </div>
    </aside>
  );
}
