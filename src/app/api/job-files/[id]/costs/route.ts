import { requireActor } from '@/server/auth';
import { costAction, costSheet } from '@/server/costsheet';
import { route, body } from '@/server/http';
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
/** Points 22 / 23: the shipment's cost and selling sheet; extra costs; Submit to Accounts and Accounts' decision. */
export const GET = route(async (req, { params }) => costSheet(await requireActor(req), params.id));
export const POST = route(async (req, { params }) => costAction(await requireActor(req), params.id, await body(req)));
