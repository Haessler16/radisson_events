'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { KeyRound, Loader2, LogOut } from 'lucide-react';
import {
  ApiError,
  apiFetch,
  hasClientCsrfCookie,
  refreshCsrfCookie,
} from '@/lib/client-api';
import { ErrorBanner } from '@/components/ui/feedback';
import { ThemeToggle } from '@/components/ui/theme-toggle';

export function PasswordChangeForm({ mustChangePassword }: { mustChangePassword: boolean }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const csrfReady = useRef<Promise<void> | null>(null);

  // A página fica fora do AppProvider: garante o cookie CSRF desta sessão
  // também em navegação direta/refresh antes de qualquer mutação.
  useEffect(() => {
    csrfReady.current = refreshCsrfCookie().catch(() => undefined);
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (newPassword.length < 8) {
      setError('A nova senha deve ter ao menos 8 caracteres.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('A confirmação não confere com a nova senha.');
      return;
    }
    if (newPassword === currentPassword) {
      setError('A nova senha deve ser diferente da atual.');
      return;
    }
    setBusy(true);
    try {
      await csrfReady.current;
      if (!hasClientCsrfCookie()) {
        await refreshCsrfCookie().catch(() => undefined);
      }
      await apiFetch('/api/account/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setDone(true);
      if (mustChangePassword) {
        window.location.href = '/dashboard';
      } else {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
      }
    } catch (requestError) {
      setError(
        requestError instanceof ApiError
          ? requestError.message
          : 'Não foi possível alterar a senha.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await apiFetch('/api/session', { method: 'DELETE' });
    } catch {
      // segue para o login
    }
    window.location.href = '/login';
  }

  return (
    <div className="w-full max-w-md">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <div className="text-center mb-7">
        <div className="text-[26px] tracking-[.24em] font-light text-gold">RADISSON</div>
        <div className="eyebrow mt-1">HOTEL CURITIBA · EVENTOS</div>
      </div>
      <form onSubmit={submit} className="panel p-7" noValidate>
        <span className="h-11 w-11 rounded-xl bg-surface-soft text-gold flex items-center justify-center">
          <KeyRound size={19} />
        </span>
        <h1 className="text-xl font-semibold mt-5">
          {mustChangePassword ? 'Defina sua nova senha' : 'Alterar senha'}
        </h1>
        <p className="text-xs text-muted mt-2 leading-relaxed">
          {mustChangePassword
            ? 'Este é seu primeiro acesso com senha temporária. Escolha uma senha própria para continuar.'
            : 'Informe sua senha atual e escolha uma nova senha com pelo menos 8 caracteres.'}
        </p>

        <label className="text-xs font-semibold block mt-6 mb-2" htmlFor="current-password">
          Senha atual
        </label>
        <input
          id="current-password"
          type="password"
          autoComplete="current-password"
          className="field"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          required
          disabled={busy}
        />

        <label className="text-xs font-semibold block mt-4 mb-2" htmlFor="new-password">
          Nova senha
        </label>
        <input
          id="new-password"
          type="password"
          autoComplete="new-password"
          className="field"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          minLength={8}
          required
          disabled={busy}
        />

        <label className="text-xs font-semibold block mt-4 mb-2" htmlFor="confirm-password">
          Confirmar nova senha
        </label>
        <input
          id="confirm-password"
          type="password"
          autoComplete="new-password"
          className="field"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          minLength={8}
          required
          disabled={busy}
        />

        {error && (
          <ErrorBanner className="mt-4" title="Não foi possível alterar a senha" message={error} />
        )}
        {done && !mustChangePassword && (
          <p className="mt-4 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
            Senha alterada com sucesso.
          </p>
        )}

        <button
          type="submit"
          className="btn-primary w-full mt-5 flex items-center justify-center gap-2"
          disabled={busy}
          aria-busy={busy}
        >
          {busy && <Loader2 size={18} className="animate-spin" />}
          {busy ? 'Salvando...' : 'Salvar nova senha'}
        </button>

        <div className="mt-4 flex items-center justify-between gap-3">
          {!mustChangePassword ? (
            <Link href="/dashboard" className="text-xs text-muted hover:text-ink">
              Voltar ao painel
            </Link>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="btn-quiet flex items-center gap-1.5 text-xs"
            onClick={() => void logout()}
            disabled={busy}
          >
            <LogOut size={14} /> Sair
          </button>
        </div>
      </form>
    </div>
  );
}
