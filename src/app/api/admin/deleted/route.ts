import { requireActor } from '@/server/auth';
import { deleteImpact, deleteRecord, listDeleted, restoreRecord } from '@/server/deletion';
import { route, body, params as qs } from '@/server/http';
export const dynamic = 'force-dynamic';
/** 8 Dec (point 5), Superadmin only: GET ?kind=&id= → what deleting it means; GET → the deleted list; POST { action: delete | restore }. */
export const GET = route(async (req) => { const a = await requireActor(req), p = qs(req); return p.kind ? deleteImpact(a, p.kind, p.id) : listDeleted(a); });
export const POST = route(async (req) => { const a = await requireActor(req), b = await body(req); return b.action === 'restore' ? restoreRecord(a, b) : deleteRecord(a, b); });
