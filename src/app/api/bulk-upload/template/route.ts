import { requireActor } from '@/server/auth';
import { template } from '@/server/bulkimport';
import { route } from '@/server/http';
export const dynamic = 'force-dynamic';
/** The Excel template for the bulk upload of customers and vendors. */
export const GET = route(async (req) => {
  // 9 Dec: two templates — ?kind=customers or ?kind=agents
  const kind = new URL(req.url).searchParams.get('kind') === 'agents' ? 'agents' : 'customers';
  const body = await template(await requireActor(req), kind);
  return new Response(body, { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="RFS-CRM-${kind}-template.xlsx"` } });
});
