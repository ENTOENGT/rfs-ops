import { requireActor } from '@/server/auth';
import { reuseRate, similarRates } from '@/server/ratehistory';
import { route, body } from '@/server/http';
export const dynamic = 'force-dynamic';
/** 4 Dec (point 8): earlier vendor rates for a similar shipment; POST reuses one (confirmed by the person). */
export const GET = route(async (req, { params }) => similarRates(await requireActor(req), params.id));
export const POST = route(async (req, { params }) => reuseRate(await requireActor(req), params.id, await body(req)));
