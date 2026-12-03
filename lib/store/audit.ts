import { randomUUID } from 'node:crypto';
import type { Actor, AuditLogRecord } from '../domain/types.ts';
import { AppError } from '../security/errors.ts';

export { AppError } from '../security/errors.ts';

export function actorLabel(actor: Actor): string {
  // O label nunca é aceito do cliente: só é preenchido depois que o store
  // resolve o funcionário no banco (ver SupabaseStore/JsonStore).
  return actor.label?.trim() || 'Operação compartilhada';
}

function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length <= 4) return value ? '****' : '';
  return `****${digits.slice(-4)}`;
}

/** Minimização de dados pessoais nos logs de auditoria. */
export function sanitizeForAudit(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeForAudit(item));
  if (!value || typeof value !== 'object') return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (/phone|telefone|whatsapp|celular/i.test(key) && typeof item === 'string') {
      result[key] = maskPhone(item);
    } else {
      result[key] = sanitizeForAudit(item);
    }
  }
  return result;
}

export function makeAudit(input: {
  entityType: string;
  entityId: string;
  action: string;
  actor: Actor;
  beforeState: unknown;
  afterState: unknown;
  metadata?: Record<string, unknown>;
}): AuditLogRecord {
  return {
    id: randomUUID(),
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    actorEmployeeId: input.actor.employeeId ?? null,
    actorUserId: input.actor.userId ?? null,
    actorLabel: actorLabel(input.actor),
    requestId: input.actor.requestId ?? null,
    beforeState: sanitizeForAudit(input.beforeState),
    afterState: sanitizeForAudit(input.afterState),
    metadata: input.metadata ?? {},
    createdAt: new Date().toISOString(),
  };
}

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function requireReason(reason: string | null | undefined, action: string): string {
  const trimmed = (reason ?? '').trim();
  if (trimmed.length < 5) {
    throw new AppError(`Informe um motivo com pelo menos 5 caracteres para ${action}.`, 422);
  }
  return trimmed;
}
