import { redirect } from 'next/navigation';
import { AppProvider } from '@/components/app-provider';
import { SyncProvider } from '@/components/sync/sync-provider';
import { Sidebar } from '@/components/sidebar';
import { supabaseConfigured } from '@/lib/supabase/env';
import { getServerAccess } from '@/lib/supabase/server-role';

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  if (supabaseConfigured()) {
    const access = await getServerAccess();
    if (!access) {
      redirect('/login?denied=1');
    }
    if (access.mustChangePassword) {
      redirect('/alterar-senha');
    }
  }

  return (
    <AppProvider>
      <SyncProvider>
        <Sidebar>{children}</Sidebar>
      </SyncProvider>
    </AppProvider>
  );
}
