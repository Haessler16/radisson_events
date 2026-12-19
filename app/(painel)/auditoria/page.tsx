import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import AuditoriaClient from './auditoria-client';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'audit.view')) {
    return (
      <AccessDenied
        title="Auditoria restrita"
        description="Seu perfil não tem permissão para consultar a auditoria."
      />
    );
  }
  return <AuditoriaClient />;
}
