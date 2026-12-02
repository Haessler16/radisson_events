"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { LoginState } from "./types";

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

export async function signIn(
  _previousState: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!username || !password) {
    return { error: "Informe usuário e senha." };
  }

  const cookieStore = await cookies();
  const supabase = createClient(cookieStore);

  let error: { code?: string } | null = null;
  try {
    const result = await supabase.auth.signInWithPassword({
      email: toEmail(username),
      password,
    });
    error = result.error;
  } catch {
    return {
      error: "Não foi possível conectar ao serviço de login. Verifique a rede e tente novamente.",
    };
  }

  if (error) {
    if (error.code === "email_not_confirmed") {
      return {
        error: "Usuário ainda não confirmado. Confirme o e-mail no painel do Supabase.",
      };
    }
    return { error: "Usuário ou senha inválidos." };
  }

  redirect("/dashboard");
}
