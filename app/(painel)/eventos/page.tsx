import { AccessDenied } from '@/components/ui/access-denied';
import { hasPermission } from '@/lib/security/permissions';
import { getServerRole } from '@/lib/supabase/server-role';
import EventsClient from './events-client';

export const dynamic = 'force-dynamic';

/**
 * Administração de tipos de evento e edições exige `events.manage`
 * (owner/admin). As rotas de escrita também repetem a checagem no servidor.
 */
export default async function EventsPage() {
  const role = await getServerRole();
  if (!hasPermission(role, 'events.manage')) {
    return (
      <AccessDenied
        title="Eventos restrito"
        description="Seu perfil não tem permissão para administrar tipos de evento e edições."
      />
    );
  }
  return <EventsClient />;
}
