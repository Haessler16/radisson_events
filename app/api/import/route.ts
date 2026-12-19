import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { IMPORT_MAX_BODY_BYTES } from '@/lib/security/request';
import { importCommitSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      permission: 'import.use',
      // Importações são operações caras e raras: janela longa e limite baixo.
      rateLimit: { bucket: 'import:commit', limit: 10, windowSeconds: 3600 },
    },
    async ({ actor }) => {
      const payload = await readJson(request, importCommitSchema, {
        maxBytes: IMPORT_MAX_BODY_BYTES,
      });
      const store = await getStore(request);
      const result = await store.commitImport(payload, actor);
      return json({ result }, { status: 201 });
    },
  );
}
