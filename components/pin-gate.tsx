'use client';

import { useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { ThemeToggle } from './ui/theme-toggle';

export function PinGate({ onLogin }: { onLogin: (pin: string) => Promise<void> }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!pin.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onLogin(pin.trim());
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível entrar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative min-h-screen flex items-center justify-center p-5 bg-canvas">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md">
        <div className="text-center mb-7">
          <div className="text-[26px] tracking-[.24em] font-light text-gold">RADISSON</div>
          <div className="eyebrow mt-1">HOTEL CURITIBA · EVENTOS</div>
        </div>
        <form onSubmit={submit} className="panel p-7">
          <span className="h-11 w-11 rounded-xl bg-surface-soft text-gold flex items-center justify-center">
            <KeyRound size={19} />
          </span>
          <h1 className="text-xl font-semibold mt-5">Acesso da equipe</h1>
          <p className="text-xs text-muted mt-2 leading-relaxed">
            Acesso operacional compartilhado. Informe o PIN da recepção para consultar e
            atualizar as reservas.
          </p>
          <label className="text-xs font-semibold block mt-6 mb-2" htmlFor="pin">
            PIN de acesso
          </label>
          <input
            id="pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            className="field text-center tracking-[.3em]"
            value={pin}
            onChange={(event) => setPin(event.target.value)}
            placeholder="••••••"
            autoFocus
          />
          {error && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 mt-3">
              {error}
            </p>
          )}
          <button className="btn-primary w-full mt-5 flex items-center justify-center gap-2" disabled={busy}>
            {busy && <Loader2 size={15} className="animate-spin" />}
            {busy ? 'Entrando...' : 'Entrar'}
          </button>
        </form>
        <p className="text-[10px] text-center text-faint mt-5 leading-relaxed">
          Acesso restrito à equipe do Radisson Hotel Curitiba. Não compartilhe o PIN.
        </p>
      </div>
    </main>
  );
}
