import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import ImportarClient from './importar-client';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'import.use')) {
    return (
      <AccessDenied
        title="Importação restrita"
        description="Seu perfil não tem permissão para importar planilhas."
      />
    );
  }
  return <ImportarClient />;
}
