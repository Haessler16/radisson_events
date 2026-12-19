'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Save,
  ShieldCheck,
  UserPlus,
  Users as UsersIcon,
} from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Modal } from '@/components/ui/modal';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorBanner, LoadingState } from '@/components/ui/feedback';
import { ApiError, apiFetch } from '@/lib/client-api';
import {
  ALL_PERMISSIONS,
  MANAGED_ROLES,
  PERMISSION_CATALOG,
  applyProtectedPermissionRules,
  defaultRolePermissionMap,
  fixedProtectedPermission,
  toggleRolePermission,
  type ManagedRole,
  type Permission,
  type PermissionMeta,
  type RolePermissionMap,
} from '@/lib/security/permissions';
import { sessionHasPermission } from '@/lib/security/session-permissions';

type AdminUser = {
  userId: string;
  email: string;
  role: string;
  active: boolean;
  mustChangePassword: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  disabledAt: string | null;
  lastSignInAt: string | null;
};

type Matrix = Record<ManagedRole, RolePermissionMap>;

const ROLE_LABELS: Record<string, string> = {
  owner: 'Owner (fixo)',
  admin: 'Admin',
  eventos: 'Eventos',
  operator: 'Operador',
};

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('pt-BR');
}

function normalizeMatrix(raw: Partial<Record<ManagedRole, Record<string, boolean>>>): Matrix {
  const matrix = {} as Matrix;
  for (const role of MANAGED_ROLES) {
    const base = defaultRolePermissionMap(role);
    const source = raw[role] ?? {};
    for (const permission of ALL_PERMISSIONS) base[permission] = source[permission] === true;
    matrix[role] = applyProtectedPermissionRules(role, base);
  }
  return matrix;
}

export function UsersAdminClient() {
  const { session, notify } = useApp();
  const isOwner = sessionHasPermission(session, 'users.manage_owner');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [matrixError, setMatrixError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingMatrix, setSavingMatrix] = useState(false);
  const [dirtyRoles, setDirtyRoles] = useState<Set<ManagedRole>>(new Set());

  const [createOpen, setCreateOpen] = useState(false);
  const [createEmail, setCreateEmail] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [createRole, setCreateRole] = useState<ManagedRole>('operator');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  const [toggleTarget, setToggleTarget] = useState<AdminUser | null>(null);

  const loadUsers = useCallback(async () => {
    try {
      const data = await apiFetch<{ users: AdminUser[] }>('/api/users');
      setUsers(Array.isArray(data.users) ? data.users : []);
      setLoadError('');
    } catch (error) {
      setLoadError(
        error instanceof ApiError ? error.message : 'Não foi possível carregar os usuários.',
      );
    }
  }, []);

  const loadMatrix = useCallback(async () => {
    if (!isOwner) return;
    try {
      const data = await apiFetch<{ permissions: Partial<Record<ManagedRole, Record<string, boolean>>> }>(
        '/api/users/permissions',
      );
      setMatrix(normalizeMatrix(data.permissions));
      setMatrixError('');
    } catch (error) {
      setMatrixError(
        error instanceof ApiError
          ? error.message
          : 'Não foi possível carregar a matriz de permissões.',
      );
    }
  }, [isOwner]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([loadUsers(), loadMatrix()]).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [loadUsers, loadMatrix]);

  const canEditUser = useCallback(
    (user: AdminUser): boolean => {
      if (user.role === 'owner') return false;
      if (session?.userId && user.userId === session.userId) return false;
      return true;
    },
    [session?.userId],
  );

  async function changeRole(user: AdminUser, role: ManagedRole) {
    if (!canEditUser(user) || user.role === role) return;
    setBusyId(user.userId);
    try {
      await apiFetch(`/api/users/${encodeURIComponent(user.userId)}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      notify(`Papel de ${user.email} atualizado para ${ROLE_LABELS[role] ?? role}.`);
      await loadUsers();
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'Não foi possível alterar o papel.',
        'error',
      );
      await loadUsers();
    } finally {
      setBusyId(null);
    }
  }

  async function toggleActive() {
    const target = toggleTarget;
    if (!target) return;
    setBusyId(target.userId);
    try {
      await apiFetch(`/api/users/${encodeURIComponent(target.userId)}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !target.active }),
      });
      notify(target.active ? `Usuário ${target.email} desativado.` : `Usuário ${target.email} reativado.`);
      await loadUsers();
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'Não foi possível alterar o acesso.',
        'error',
      );
      await loadUsers();
    } finally {
      setBusyId(null);
      setToggleTarget(null);
    }
  }

  async function createUser(event: React.FormEvent) {
    event.preventDefault();
    setCreateError('');
    if (!createEmail.trim()) {
      setCreateError('Informe o e-mail do usuário.');
      return;
    }
    if (createPassword.length < 8) {
      setCreateError('A senha temporária deve ter ao menos 8 caracteres.');
      return;
    }
    setCreateBusy(true);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          email: createEmail.trim(),
          temporaryPassword: createPassword,
          role: createRole,
        }),
      });
      notify('Usuário criado. Ele deverá definir uma nova senha no primeiro acesso.');
      setCreateOpen(false);
      setCreateEmail('');
      setCreatePassword('');
      setCreateRole('operator');
      await loadUsers();
    } catch (error) {
      setCreateError(
        error instanceof Error ? error.message : 'Não foi possível criar o usuário.',
      );
    } finally {
      setCreateBusy(false);
    }
  }

  function setPermission(role: ManagedRole, permission: Permission, value: boolean) {
    if (!matrix) return;
    if (fixedProtectedPermission(role, permission) !== null) return;
    setMatrix((current) => {
      if (!current) return current;
      return {
        ...current,
        [role]: toggleRolePermission(role, current[role], permission, value),
      };
    });
    setDirtyRoles((current) => new Set(current).add(role));
  }

  async function saveMatrix() {
    if (!matrix || dirtyRoles.size === 0) return;
    setSavingMatrix(true);
    try {
      let latest = matrix;
      for (const role of MANAGED_ROLES) {
        if (!dirtyRoles.has(role)) continue;
        const data = await apiFetch<{ permissions: Partial<Record<ManagedRole, Record<string, boolean>>> }>(
          '/api/users/permissions',
          {
            method: 'PUT',
            body: JSON.stringify({ role, permissions: matrix[role] }),
          },
        );
        latest = normalizeMatrix(data.permissions);
        setMatrix(latest);
      }
      setDirtyRoles(new Set());
      notify('Matriz de permissões salva e registrada na auditoria.');
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'Não foi possível salvar a matriz.',
        'error',
      );
      await loadMatrix();
      setDirtyRoles(new Set());
    } finally {
      setSavingMatrix(false);
    }
  }

  const groupedCatalog = useMemo(() => {
    const groups = new Map<string, PermissionMeta[]>();
    for (const item of PERMISSION_CATALOG) {
      const list = groups.get(item.section) ?? [];
      list.push(item);
      groups.set(item.section, list);
    }
    return [...groups.entries()];
  }, []);

  if (loading) return <LoadingState label="Carregando usuários e acessos..." />;

  return (
    <>
      <PageHeader
        eyebrow="CONTROLE DE ACESSO"
        title="Usuários e permissões"
        subtitle="Crie usuários com senha temporária, defina papéis, ative ou desative contas. O owner é fixo e somente ele edita a matriz de permissões."
        actions={
          <>
            <button
              className="btn-quiet flex items-center gap-2"
              onClick={() => {
                setLoading(true);
                Promise.all([loadUsers(), loadMatrix()]).finally(() => setLoading(false));
              }}
            >
              <RefreshCw size={14} /> Atualizar
            </button>
            <button
              className="btn-primary flex items-center gap-2"
              onClick={() => {
                setCreateError('');
                setCreateOpen(true);
              }}
            >
              <UserPlus size={15} /> Novo usuário
            </button>
          </>
        }
      />

      {loadError && (
        <ErrorBanner
          className="mb-4"
          title="Não foi possível carregar os usuários"
          message={loadError}
        />
      )}

      <section className="panel overflow-hidden mb-6">
        <div className="p-5 border-b border-line flex flex-wrap justify-between items-center gap-2">
          <div>
            <div className="eyebrow">CONTAS</div>
            <h2 className="font-semibold mt-1">Usuários do sistema</h2>
          </div>
          <span className="text-[10px] text-faint">{users.length} conta(s)</span>
        </div>
        {users.length === 0 ? (
          <EmptyState
            icon={UsersIcon}
            title="Nenhum usuário encontrado"
            description="Crie o primeiro usuário para liberar o acesso ao sistema."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>E-mail</th>
                  <th>Papel</th>
                  <th>Situação</th>
                  <th>Senha</th>
                  <th>Último acesso</th>
                  <th aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {users.map((user) => {
                  const editable = canEditUser(user);
                  const locked = !editable;
                  return (
                    <tr key={user.userId}>
                      <td>
                        <div className="font-semibold text-ink-soft">{user.email || '—'}</div>
                        {session?.userId === user.userId && (
                          <div className="text-[10px] text-faint mt-0.5">Você</div>
                        )}
                      </td>
                      <td>
                        {user.role === 'owner' ? (
                          <span className="pill bg-gold-soft text-ink inline-flex items-center gap-1">
                            <Lock size={11} /> Owner (fixo)
                          </span>
                        ) : (
                          <select
                            className="field !w-auto !py-2 text-xs"
                            value={user.role}
                            disabled={locked || busyId === user.userId}
                            aria-label={`Papel de ${user.email}`}
                            onChange={(event) =>
                              void changeRole(user, event.target.value as ManagedRole)
                            }
                          >
                            {MANAGED_ROLES.map((role) => (
                              <option key={role} value={role}>
                                {ROLE_LABELS[role]}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>
                        <span
                          className={`pill ${
                            user.active
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {user.active ? 'Ativo' : 'Desativado'}
                        </span>
                      </td>
                      <td>
                        {user.mustChangePassword ? (
                          <span className="pill bg-amber-50 text-amber-800 inline-flex items-center gap-1">
                            <KeyRound size={11} /> Troca obrigatória
                          </span>
                        ) : (
                          <span className="text-xs text-muted inline-flex items-center gap-1">
                            <Check size={12} /> Definida
                          </span>
                        )}
                      </td>
                      <td className="text-xs text-muted">{formatDateTime(user.lastSignInAt)}</td>
                      <td>
                        {editable && (
                          <button
                            className="btn-quiet !px-2.5 !py-2 text-[10px]"
                            disabled={busyId === user.userId}
                            onClick={() => setToggleTarget(user)}
                          >
                            {user.active ? 'Desativar' : 'Reativar'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="px-5 py-3 border-t border-line text-[11px] text-muted leading-relaxed">
          O owner não pode ser alterado, desativado ou editado. Administradores não alteram o
          próprio acesso nem o owner. Toda mudança fica registrada na auditoria.
        </div>
      </section>

      {isOwner && (
        <section className="panel overflow-hidden">
          <div className="p-5 border-b border-line flex flex-wrap justify-between items-center gap-3">
            <div>
              <div className="eyebrow">MATRIZ DE PERMISSÕES</div>
              <h2 className="font-semibold mt-1">Permissões por papel</h2>
              <p className="text-xs text-muted mt-1">
                Somente o owner edita. Permissões protegidas e dependências são aplicadas no
                servidor e no banco.
              </p>
            </div>
            <button
              className="btn-primary flex items-center gap-2"
              onClick={() => void saveMatrix()}
              disabled={savingMatrix || dirtyRoles.size === 0}
            >
              {savingMatrix ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Save size={14} />
              )}
              Salvar permissões
            </button>
          </div>
          {matrixError && (
            <div className="p-5">
              <ErrorBanner title="Matriz indisponível" message={matrixError} />
            </div>
          )}
          {matrix && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Permissão</th>
                    {MANAGED_ROLES.map((role) => (
                      <th key={role} className="text-center">
                        {ROLE_LABELS[role]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groupedCatalog.map(([section, items]) => (
                    <Fragment key={section}>
                      <tr className="bg-surface-soft/60">
                        <td colSpan={1 + MANAGED_ROLES.length}>
                          <span className="eyebrow">{section}</span>
                        </td>
                      </tr>
                      {items.map((meta) => {
                        return (
                          <tr key={meta.permission}>
                            <td>
                              <div className="font-medium text-ink-soft flex items-center gap-1.5">
                                {meta.label}
                                {meta.protected && <ShieldCheck size={12} className="text-gold" />}
                              </div>
                              <div className="text-[10px] text-faint mt-0.5">
                                {meta.description}
                              </div>
                            </td>
                            {MANAGED_ROLES.map((role) => {
                              const fixed = fixedProtectedPermission(role, meta.permission);
                              const checked = fixed !== null ? fixed : matrix[role][meta.permission];
                              const disabled = fixed !== null || savingMatrix;
                              return (
                                <td key={role} className="text-center">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={disabled}
                                    aria-label={`${meta.label} — ${ROLE_LABELS[role]}`}
                                    title={
                                      fixed !== null
                                        ? 'Permissão protegida: não editável para este papel'
                                        : undefined
                                    }
                                    onChange={(event) =>
                                      setPermission(role, meta.permission, event.target.checked)
                                    }
                                  />
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="px-5 py-3 border-t border-line text-[11px] text-muted leading-relaxed">
            <Lock size={11} className="inline mr-1" />
            Permissões protegidas: <b>Administrar usuários</b> permanece fixa (admin sempre,
            eventos/operator nunca) e <b>Administrar owner</b> é exclusiva do owner. Regras de
            dependência (ex.: editar exige visualizar) são aplicadas automaticamente.
          </div>
        </section>
      )}

      {createOpen && (
        <Modal
          title="Novo usuário"
          eyebrow="ADMINISTRAÇÃO DE USUÁRIOS"
          subtitle="A conta é criada já confirmada, sem e-mail de convite. O usuário entra com e-mail e senha temporária e deverá definir a própria senha."
          onClose={() => !createBusy && setCreateOpen(false)}
          maxWidth="max-w-[520px]"
          footer={
            <>
              <button
                type="button"
                className="btn-quiet"
                onClick={() => setCreateOpen(false)}
                disabled={createBusy}
              >
                Cancelar
              </button>
              <button
                type="submit"
                form="create-user-form"
                className="btn-primary"
                disabled={createBusy}
              >
                {createBusy ? 'Criando...' : 'Criar usuário'}
              </button>
            </>
          }
        >
          <form id="create-user-form" onSubmit={(event) => void createUser(event)} className="space-y-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5" htmlFor="new-user-email">
                E-mail
              </label>
              <input
                id="new-user-email"
                type="email"
                className="field"
                value={createEmail}
                onChange={(event) => setCreateEmail(event.target.value)}
                placeholder="pessoa@radisson.com.br"
                autoComplete="off"
                required
                disabled={createBusy}
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5" htmlFor="new-user-password">
                Senha temporária
              </label>
              <input
                id="new-user-password"
                type="text"
                className="field"
                value={createPassword}
                onChange={(event) => setCreatePassword(event.target.value)}
                placeholder="Mínimo de 8 caracteres"
                autoComplete="new-password"
                minLength={8}
                required
                disabled={createBusy}
              />
              <p className="text-[10px] text-faint mt-1">
                Compartilhe presencialmente. No primeiro acesso o usuário será obrigado a trocá-la.
              </p>
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5" htmlFor="new-user-role">
                Papel inicial
              </label>
              <select
                id="new-user-role"
                className="field"
                value={createRole}
                onChange={(event) => setCreateRole(event.target.value as ManagedRole)}
                disabled={createBusy}
              >
                {MANAGED_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
            </div>
            {createError && (
              <ErrorBanner title="Não foi possível criar" message={createError} />
            )}
          </form>
        </Modal>
      )}

      <ConfirmDialog
        open={Boolean(toggleTarget)}
        title={toggleTarget?.active ? 'Desativar usuário' : 'Reativar usuário'}
        message={
          toggleTarget?.active
            ? `${toggleTarget.email} perderá o acesso ao sistema imediatamente. O histórico permanece preservado.`
            : `${toggleTarget?.email ?? ''} voltará a conseguir entrar no sistema com o papel atual.`
        }
        confirmLabel={toggleTarget?.active ? 'Desativar' : 'Reativar'}
        danger={Boolean(toggleTarget?.active)}
        onConfirm={toggleActive}
        onClose={() => setToggleTarget(null)}
      />
    </>
  );
}
