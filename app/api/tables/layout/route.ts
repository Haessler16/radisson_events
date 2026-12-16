import { saveTableLayoutRoute } from '@/lib/api/tables/handlers';

export const dynamic = 'force-dynamic';

export async function PATCH(request: Request) {
  return saveTableLayoutRoute(request);
}
