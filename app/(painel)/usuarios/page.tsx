import { AccessDenied } from '@/components/ui/access-denied';
import { accessHasPermission, getServerAccess } from '@/lib/supabase/server-role';
import { UsersAdminClient } from './users-client';

export const dynamic = 'force-dynamic';

export default async function UsersPage() {
  const access = await getServerAccess();
  if (!accessHasPermission(access, 'users.manage')) {
    return (
      <AccessDenied
        title="Usuários restrito"
        description="Seu perfil não tem permissão para administrar usuários e acessos."
      />
    );
  }
  return <UsersAdminClient />;
}
