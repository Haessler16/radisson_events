import { redirect } from "next/navigation";
import { supabaseConfigured } from "@/lib/supabase/env";
import { getServerAccess } from "@/lib/supabase/server-role";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  // Sin Supabase configurado no hay login posible; se mantiene el modo demo/PIN.
  if (!supabaseConfigured()) {
    redirect("/dashboard");
  }

  const access = await getServerAccess();
  if (access) {
    redirect(access.mustChangePassword ? "/alterar-senha" : "/dashboard");
  }

  return <LoginForm />;
}
