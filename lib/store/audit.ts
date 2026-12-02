import { randomUUID } from 'node:crypto';
import type { Actor, AuditLogRecord } from '../domain/types';

export class AppError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.details = details;
  }
}

export function actorLabel(actor: Actor): string {
  return actor.label?.trim() || 'Operação compartilhada';
}

function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length <= 4) return value ? '****' : '';
  return `****${digits.slice(-4)}`;
}

/** Evita gravar telefone completo em logs de auditoria (proteção de dados pessoais). */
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
    actorLabel: actorLabel(input.actor),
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
