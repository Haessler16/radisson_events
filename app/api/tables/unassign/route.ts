import { unassignReservationRoute } from '@/lib/api/tables/handlers';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return unassignReservationRoute(request);
}
