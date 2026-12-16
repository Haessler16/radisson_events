import { getTableMapRoute } from '@/lib/api/tables/handlers';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return getTableMapRoute(request);
}
