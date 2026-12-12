import { requireActor } from '@/server/auth';
import { importAgreement, listAgreements } from '@/server/agreements';
import { route, body } from '@/server/http';
export const dynamic = 'force-dynamic';
/** 12 Dec: trade agreements (CEPA) — GET the loaded ones; POST { file, name, agreement, preview } checks or loads a schedule. */
export const GET = route(async (req) => { await requireActor(req); return { agreements: await listAgreements() }; });
export const POST = route(async (req) => importAgreement(await requireActor(req), await body(req)));
