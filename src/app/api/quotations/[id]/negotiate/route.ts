import { requireActor } from '@/server/auth';
import { negotiationPlan, setVendorAsk } from '@/server/negotiate';
import { route, body, params } from '@/server/http';
export const dynamic = 'force-dynamic';
/** Points 11 / 12: the numbers for a customer's target price; POST keeps the rate to ask the vendor for. */
export const GET = route(async (req, { params: p }) => negotiationPlan(await requireActor(req), p.id, params(req)));
export const POST = route(async (req) => setVendorAsk(await requireActor(req), await body(req)));
