import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import SincronizacaoClient from './sincronizacao-client';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'sync.use')) {
    return (
      <AccessDenied
        title="Sincronização restrita"
        description="Seu perfil não tem permissão para acessar a sincronização."
      />
    );
  }
  return <SincronizacaoClient />;
}
