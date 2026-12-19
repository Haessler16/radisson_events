import { redirect } from 'next/navigation';
import { supabaseConfigured } from '@/lib/supabase/env';
import { getServerPasswordChangeContext } from '@/lib/supabase/server-role';
import { PasswordChangeForm } from './password-change-form';

export const dynamic = 'force-dynamic';

export default async function ChangePasswordPage() {
  let mustChangePassword = false;
  let recoveryPending = false;
  if (supabaseConfigured()) {
    const context = await getServerPasswordChangeContext();
    if (!context) redirect('/login?denied=1');
    mustChangePassword = context.access.mustChangePassword;
    recoveryPending = context.recoveryPending;
  }
  return (
    <main className="min-h-screen flex items-center justify-center p-5 bg-canvas">
      <PasswordChangeForm
        mustChangePassword={mustChangePassword}
        recoveryPending={recoveryPending}
      />
    </main>
  );
}
