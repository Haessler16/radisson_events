import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import InformacoesClient from './informacoes-client';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'information.view')) {
    return (
      <AccessDenied
        title="Informações restrita"
        description="Seu perfil não tem permissão para acessar as informações."
      />
    );
  }
  return <InformacoesClient />;
}
