/**
 * Filtro de snapshot por permissões efetivas (`/api/state`).
 *
 * A autorização real continua no servidor/RLS; este filtro garante que a
 * resposta HTTP não carregue seções que o usuário não pode consultar (ex.:
 * `auditLogs` sem `audit.view`, `metricSnapshots` sem `analytics.view`).
 * Seções negadas voltam como lista vazia.
 */
import type { DataSnapshot } from '../domain/types.ts';
import { permissionsFor, type Permission } from '../security/permissions.ts';

function can(permissions: readonly Permission[], permission: Permission): boolean {
  return permissions.includes(permission);
}

export function filterSnapshotByPermissions(
  snapshot: DataSnapshot,
  permissions: readonly Permission[],
): DataSnapshot {
  const canEvents = can(permissions, 'events.view');
  const canReservations = can(permissions, 'reservations.view');
  const canAnalytics = can(permissions, 'analytics.view');
  const canEmployees = can(permissions, 'employees.view');
  const canInfo = can(permissions, 'information.view');
  const canAudit = can(permissions, 'audit.view');
  const canImport = can(permissions, 'import.use');

  return {
    events: canEvents ? snapshot.events : [],
    eventTypes: canEvents ? snapshot.eventTypes : [],
    legacyFinancials: canReservations || canAnalytics ? snapshot.legacyFinancials : [],
    metricSnapshots: canAnalytics ? snapshot.metricSnapshots : [],
    employees: canEmployees ? snapshot.employees : [],
    reservations: canReservations ? snapshot.reservations : [],
    payments: canReservations ? snapshot.payments : [],
    infoBlocks: canInfo ? snapshot.infoBlocks : [],
    auditLogs: canAudit ? snapshot.auditLogs : [],
    importBatches: canImport ? snapshot.importBatches : [],
    serverTime: snapshot.serverTime,
  };
}

/** Permissões estáticas do papel, usadas apenas em fallback de identidades antigas. */
export function fallbackPermissions(role: Parameters<typeof permissionsFor>[0]): Permission[] {
  return permissionsFor(role);
}
