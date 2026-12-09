import { requireActor } from '@/server/auth';
import { rateLibrary } from '@/server/ratelibrary';
import { route, params } from '@/server/http';
export const dynamic = 'force-dynamic';
export const GET = route(async (req) => rateLibrary(await requireActor(req), params(req)));
