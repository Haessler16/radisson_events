import { redirect } from 'next/navigation';
import { supabaseConfigured } from '@/lib/supabase/env';
import { getServerAccess } from '@/lib/supabase/server-role';
import { PasswordChangeForm } from './password-change-form';

export const dynamic = 'force-dynamic';

export default async function ChangePasswordPage() {
  let mustChangePassword = false;
  if (supabaseConfigured()) {
    const access = await getServerAccess();
    if (!access) redirect('/login?denied=1');
    mustChangePassword = access.mustChangePassword;
  }
  return (
    <main className="min-h-screen flex items-center justify-center p-5 bg-canvas">
      <PasswordChangeForm mustChangePassword={mustChangePassword} />
    </main>
  );
}
