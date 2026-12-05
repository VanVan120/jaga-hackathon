import { ACTION_NAMES, EVIDENCE_FILES, type InvestigatorAnswer } from '../../../../../shared/src/contracts.ts';
import schema from '../../../../prompts/answer.schema.json' with { type: 'json' };

interface AnswerSchema {
  anyOf?: AnswerSchema[];
  enum?: readonly string[];
  type?: string;
  properties?: Record<string, AnswerSchema>;
  items?: AnswerSchema;
}

function matchesSchema(value: unknown, rule: AnswerSchema): boolean {
  if (rule.anyOf) return rule.anyOf.some((option) => matchesSchema(value, option));
  switch (rule.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value) || !rule.properties) return false;
      const fields = Object.entries(rule.properties);
      const record = value as Record<string, unknown>;
      return Object.keys(record).length === fields.length
        && fields.every(([key, field]) => Object.hasOwn(record, key) && matchesSchema(record[key], field));
    }
    case 'array': {
      const item = rule.items;
      return item !== undefined && Array.isArray(value) && value.every((entry) => matchesSchema(entry, item));
    }
    case 'string':
      return typeof value === 'string' && (!rule.enum || rule.enum.includes(value));
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isSafeInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    default:
      return false;
  }
}

export function parseAnswer(text: string): InvestigatorAnswer | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!matchesSchema(value, schema as AnswerSchema)) return null;

  const answer = value as InvestigatorAnswer;
  if (!ACTION_NAMES.includes(answer.recommended_action) || answer.confidence < 0 || answer.confidence > 1) return null;
  answer.need_more_evidence = answer.need_more_evidence.filter((file) => EVIDENCE_FILES.some((name) => name === file));
  const { action_params: params } = answer;
  switch (answer.recommended_action) {
    case 'rollback_release':
      return 'to_release' in params && params.to_release > 0 ? answer : null;
    case 'restore_config':
      return 'version' in params && params.version > 0 ? answer : null;
    case 'set_flag':
      return 'flag' in params ? answer : null;
    default:
      return Object.keys(params).length === 0 ? answer : null;
  }
}
