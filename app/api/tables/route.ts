import { createTableRoute, listTablesRoute } from '@/lib/api/tables/handlers';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return listTablesRoute(request);
}

export async function POST(request: Request) {
  return createTableRoute(request);
}
