import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import ReservasClient from './reservas-client';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'reservations.view')) {
    return (
      <AccessDenied
        title="Reservas restrita"
        description="Seu perfil não tem permissão para consultar as reservas."
      />
    );
  }
  return <ReservasClient />;
}
