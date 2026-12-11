import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppProvider } from '@/components/app-provider';
import { SyncProvider } from '@/components/sync/sync-provider';
import { Sidebar } from '@/components/sidebar';
import { supabaseConfigured } from '@/lib/supabase/env';
import { createClient } from '@/lib/supabase/server';

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  if (supabaseConfigured()) {
    const cookieStore = await cookies();
    const supabase = createClient(cookieStore);
    const { data } = await supabase.auth.getClaims();

    if (!data?.claims) {
      redirect('/login');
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
