"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isAllowedOrigin } from "@/lib/security/csrf";
import { isProduction } from "@/lib/security/config";
import { AppError } from "@/lib/security/errors";
import { securityLog } from "@/lib/security/logging";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { hashKey } from "@/lib/security/request";
import { fetchMyAccess } from "@/lib/supabase/access";
import { getSupabaseEnv, supabaseConfigured } from "@/lib/supabase/env";
import {
  CSRF_COOKIE_NAME,
  csrfCookieOptions,
  csrfTokenForSession,
} from "@/lib/auth";
import type { LoginState } from "./types";

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * O Supabase Auth usa e-mail internamente. Para permitir login apenas com
 * "usuário", convertemos `admin` em `admin@radisson.local` (ou no domínio
 * definido em AUTH_EMAIL_DOMAIN). Se o usuário digitar um e-mail completo,
 * ele é usado como está.
 */
function toEmail(username: string): string {
  const value = username.trim().toLowerCase();
  if (value.includes("@")) return value;

  const domain = process.env.AUTH_EMAIL_DOMAIN?.trim() || "radisson.local";
  return `${value}@${domain}`;
}

function clientIpFromHeaders(store: Awaited<ReturnType<typeof headers>>): string {
  const forwarded = store.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return store.get("x-real-ip")?.trim() || "unknown";
}

/**
 * Server Action de login.
 * - Valida a origem contra a allowlist exata (não confia no Host).
 * - Rate limit distribuído por IP e por conta, antes de chamar o Supabase.
 * - Mensagens genéricas: não revela se a conta existe.
 */
export async function signIn(
  _previousState: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  const headerStore = await headers();
  const origin = headerStore.get("origin");
  if (isProduction() && (!origin || !isAllowedOrigin(origin))) {
    securityLog("auth.origin_rejected", { action: "signIn" });
    return { error: "Requisição não autorizada." };
  }

  if (!username || !password) {
    return { error: "Informe usuário e senha." };
  }
  if (username.length > 120 || password.length > 200) {
    return { error: "Usuário ou senha inválidos." };
  }
  if (CONTROL_CHARS.test(username) || CONTROL_CHARS.test(password)) {
    return { error: "Usuário ou senha inválidos." };
  }

  const email = toEmail(username);
  const ip = clientIpFromHeaders(headerStore);
  const accountHash = await hashKey("login-account", email);

  try {
    await enforceRateLimit(
      { bucket: "auth:login:ip", limit: 20, windowSeconds: 600, strict: true },
      `ip:${ip}`,
    );
    await enforceRateLimit(
      { bucket: "auth:login:account", limit: 10, windowSeconds: 600, strict: true },
      `account:${accountHash}`,
    );
  } catch (error) {
    if (error instanceof AppError) {
      if (error.status === 429) {
        return { error: "Muitas tentativas. Aguarde alguns minutos e tente novamente." };
      }
      if (error.status === 503) {
        return { error: "Serviço de login temporariamente indisponível. Tente novamente." };
      }
    }
    throw error;
  }

  const cookieStore = await cookies();
  const supabase = createClient(cookieStore);

  let error: { code?: string } | null = null;
  try {
    const result = await supabase.auth.signInWithPassword({ email, password });
    error = result.error;
  } catch {
    return {
      error: "Não foi possível conectar ao serviço de login. Verifique a rede e tente novamente.",
    };
  }

  if (error) {
    securityLog("auth.login_failed", { account: accountHash });
    if (error.code === "email_not_confirmed") {
      return {
        error: "Usuário ainda não confirmado. Confirme o e-mail no painel do Supabase.",
      };
    }
    return { error: "Usuário ou senha inválidos." };
  }

  // Verifica no banco se a conta está ativa e obtém o acesso efetivo
  // (matriz dinâmica + troca obrigatória de senha). Conta desativada ou
  // banida não entra, mesmo com senha correta.
  let access = null;
  let authUser: { id: string } | null = null;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const { data: userData } = await supabase.auth.getUser();
    authUser = userData.user ? { id: userData.user.id } : null;
    if (supabaseConfigured() && authUser && sessionData.session?.access_token) {
      const { supabaseUrl, supabaseKey } = getSupabaseEnv();
      access = await fetchMyAccess(
        supabaseUrl,
        supabaseKey,
        sessionData.session.access_token,
        authUser.id,
      );
    }
  } catch {
    access = null;
  }

  if (!access || !authUser) {
    try {
      await supabase.auth.signOut();
    } catch {
      // sessão sem acesso será encerrada de qualquer forma
    }
    securityLog("auth.login_denied_inactive", { account: accountHash });
    return {
      error: "Conta desativada ou sem acesso ao sistema. Procure o administrador.",
    };
  }

  securityLog("auth.login_succeeded", { account: accountHash });

  // Cookie CSRF double-submit da sessão Supabase (mesmo sessionId usado por
  // getRequestIdentity). Sem ele, a primeira troca de senha em /alterar-senha
  // falharia no pipeline de API; /api/session também o reemite ao navegar
  // diretamente para a página.
  const forwardedProto = headerStore.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const secureCookie = isProduction() || forwardedProto === "https";
  try {
    cookieStore.set(
      CSRF_COOKIE_NAME,
      await csrfTokenForSession(authUser.id),
      csrfCookieOptions(secureCookie),
    );
  } catch {
    // A página /alterar-senha busca /api/session ao montar como fallback.
    securityLog("auth.csrf_cookie_failed", { account: accountHash });
  }

  // Trilha de auditoria (append-only): usuário autenticado que entrou.
  try {
    await supabase.from("audit_logs").insert({
      entity_type: "session",
      entity_id: authUser.id,
      action: "login",
      actor_user_id: authUser.id,
      actor_label: "Sessão Supabase",
      before_state: null,
      after_state: null,
      metadata: {},
    });
  } catch {
    // Falha ao auditar não impede o login, mas fica registrada no log do servidor.
    securityLog("auth.audit_failed", { action: "login" });
  }

  redirect(access.mustChangePassword ? "/alterar-senha" : "/dashboard");
}
