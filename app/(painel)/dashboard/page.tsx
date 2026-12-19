import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import DashboardClient from './dashboard-client';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'dashboard.view')) {
    return (
      <AccessDenied
        title="Dashboard restrito"
        description="Seu perfil não tem permissão para acessar o painel inicial."
      />
    );
  }
  return <DashboardClient />;
}
