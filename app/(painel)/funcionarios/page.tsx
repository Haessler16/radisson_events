import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import FuncionariosClient from './funcionarios-client';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'employees.view')) {
    return (
      <AccessDenied
        title="Funcionários restrito"
        description="Seu perfil não tem permissão para acessar os funcionários."
      />
    );
  }
  return <FuncionariosClient />;
}
