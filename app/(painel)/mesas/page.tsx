import { Suspense } from 'react';
import { AccessDenied } from '@/components/ui/access-denied';
import { LoadingState } from '@/components/ui/feedback';
import { hasPermission } from '@/lib/security/permissions';
import { getServerRole } from '@/lib/supabase/server-role';
import MesasClient from './mesas-client';

export const dynamic = 'force-dynamic';

/**
 * Operação de Mesas exige `tables.view` (owner, admin, eventos). O operator
 * recebe acesso negado; as rotas de API repetem a verificação no servidor.
 */
export default async function TablesPage() {
  const role = await getServerRole();
  if (!hasPermission(role, 'tables.view')) {
    return (
      <AccessDenied
        title="Mesas restrito"
        description="Seu perfil não tem permissão para acessar a gestão de mesas."
      />
    );
  }
  return (
    <Suspense fallback={<LoadingState label="Carregando mesas..." />}>
      <MesasClient />
    </Suspense>
  );
}
