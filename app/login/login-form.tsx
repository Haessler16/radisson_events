"use client";

import { useActionState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { signIn } from "./actions";
import type { LoginState } from "./types";
import { ErrorBanner } from "@/components/ui/feedback";

const initialState: LoginState = { error: null };

export function LoginForm() {
  const [state, formAction, pending] = useActionState(signIn, initialState);

  return (
    <main className="min-h-screen flex items-center justify-center p-5 bg-[#f7f6f2]">
      <div className="w-full max-w-md">
        <div className="text-center mb-7">
          <div className="text-[26px] tracking-[.24em] font-light text-[#827052]">RADISSON</div>
          <div className="eyebrow mt-1">HOTEL CURITIBA · EVENTOS</div>
        </div>
        <form action={formAction} className="panel p-7">
          <span className="h-11 w-11 rounded-xl bg-[#f4f2ec] text-[#917b56] flex items-center justify-center">
            <KeyRound size={19} />
          </span>
          <h1 className="text-xl font-semibold mt-5">Acesso da equipe</h1>
          <p className="text-xs text-[#8b867a] mt-2 leading-relaxed">
            Entre com seu usuário e senha para consultar e atualizar as reservas.
          </p>

          <label className="text-xs font-semibold block mt-6 mb-2" htmlFor="username">
            Usuário
          </label>
          <input
            id="username"
            name="username"
            type="text"
            autoComplete="username"
            className="field"
            placeholder="seu.usuario"
            required
            autoFocus
            disabled={pending}
          />

          <label className="text-xs font-semibold block mt-4 mb-2" htmlFor="password">
            Senha
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            className="field"
            placeholder="••••••••"
            required
            disabled={pending}
          />

          {state.error && (
            <ErrorBanner
              className="mt-4"
              title="Não foi possível entrar"
              message={state.error}
            />
          )}

          <button
            className="btn-primary w-full mt-5 flex items-center justify-center gap-2"
            disabled={pending}
            aria-busy={pending}
          >
            {pending && <Loader2 size={18} className="animate-spin" />}
            {pending ? "Entrando..." : "Entrar"}
          </button>
        </form>
        <p className="text-[10px] text-center text-[#999386] mt-5 leading-relaxed">
          Acesso restrito à equipe do Radisson Hotel Curitiba.
        </p>
      </div>
    </main>
  );
}
