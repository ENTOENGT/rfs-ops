import { requireActor } from '@/server/auth';
import { customerSplit, splitCustomers } from '@/server/commercial';
import { route, body, params } from '@/server/http';
export const dynamic = 'force-dynamic';
/** 10 Dec: a Salesman's customers split between his Coordinators. */
export const GET = route(async (req) => customerSplit(await requireActor(req), params(req).salesman_id));
export const POST = route(async (req) => splitCustomers(await requireActor(req), await body(req)));
