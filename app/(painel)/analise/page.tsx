import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import AnaliseClient from './analise-client';

export const dynamic = 'force-dynamic';

/**
 * Guarda server-side de Analytics. A navegação apenas oculta o link; sem
 * `analytics.view` o componente cliente nem é montado e nenhum agregado é
 * calculado/exibido.
 */
export default async function AnalisePage() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'analytics.view')) {
    return (
      <AccessDenied
        title="Análise de eventos restrita"
        description="Seu perfil não tem permissão para consultar a análise de eventos."
      />
    );
  }
  return <AnaliseClient />;
}
