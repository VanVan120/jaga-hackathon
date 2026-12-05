import { OWNER_LANGUAGES, type LiveEvent, type OwnerLanguage, type OwnerTranslations } from '../../shared/src/contracts.ts';

interface OwnerMessage {
  id: string;
  text: OwnerTranslations;
}

export interface PendingApproval {
  id: string;
  incidentId?: string;
}

export interface OwnerState {
  language: OwnerLanguage;
  messages: OwnerMessage[];
  approvals: PendingApproval[];
  answered: string[];
}

export function emptyOwner(language: OwnerLanguage = 'en'): OwnerState {
  return { language, messages: [], approvals: [], answered: [] };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function addMessage(owner: OwnerState, payload: Record<string, unknown>, t: unknown): OwnerState {
  const message = record(payload.message);
  if (!message || !OWNER_LANGUAGES.every((language) => typeof message[language] === 'string')) return owner;
  const text = message as OwnerTranslations;
  const id = JSON.stringify([payload.sample === true ? undefined : t, payload.incident_id, payload.key, text.en, text.ms, text.zh]);
  if (owner.messages.some((existing) => existing.id === id)) return owner;
  return { ...owner, messages: [...owner.messages, { id, text }] };
}

export function ownerFromSnapshot(messages: unknown): OwnerState {
  if (!Array.isArray(messages)) return emptyOwner();
  return messages.reduce((owner: OwnerState, value: unknown) => {
    const saved = record(value);
    return saved ? addMessage(owner, record(saved.payload) ?? saved, saved.t) : owner;
  }, emptyOwner());
}

export function markAnswered(owner: OwnerState, id: string): OwnerState {
  if (owner.answered.includes(id)) return owner;
  return {
    ...owner,
    answered: [...owner.answered, id],
    approvals: owner.approvals.filter((approval) => approval.id !== id),
  };
}

export function applyOwnerEvent(owner: OwnerState, { type, payload, t }: LiveEvent): OwnerState {
  if (type === 'owner.message') return addMessage(owner, payload, t);
  if (payload.sample === true) return owner;

  const incidentId = typeof payload.incident_id === 'string' ? payload.incident_id : undefined;
  if ((type === 'incident.resolved' || type === 'incident.escalated') && incidentId) {
    return { ...owner, approvals: owner.approvals.filter((approval) => approval.incidentId !== incidentId) };
  }

  const id = payload.approval_id;
  if (typeof id !== 'string' || !id) return owner;
  if (type === 'approval.decided') return markAnswered(owner, id);
  if (type !== 'approval.requested' || owner.answered.includes(id) || owner.approvals.some((item) => item.id === id)) return owner;
  return { ...owner, approvals: [...owner.approvals, { id, incidentId }] };
}
