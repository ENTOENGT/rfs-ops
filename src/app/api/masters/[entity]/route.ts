import { requireActor } from '@/server/auth';
import { listMaster, createMaster, exportMaster } from '@/server/masters';
import { route, body, params } from '@/server/http';
export const dynamic = 'force-dynamic';
export const GET = route(async (req, { params: p }) => {
  const a = await requireActor(req), qp = params(req);
  if (qp.format === 'xlsx' || qp.format === 'csv') {                        // 8 Dec (point 1): the filtered list as a file
    const f = await exportMaster(a, p.entity, qp, qp.format);
    return new Response(f.body, { headers: { 'Content-Type': f.type, 'Cache-Control': 'no-store', 'X-Row-Count': String(f.count),
      'Content-Disposition': `attachment; filename="${encodeURIComponent(f.name)}"; filename*=UTF-8''${encodeURIComponent(f.name)}` } });
  }
  return listMaster(a, p.entity, qp);
});
export const POST = route(async (req, { params: p }) => createMaster(await requireActor(req), p.entity, await body(req)));
