import { requireActor } from '@/server/auth';
import { listCargoLimits, saveCargoLimit } from '@/server/cargolimits';
import { route, body } from '@/server/http';
export const dynamic = 'force-dynamic';
/** 7 Dec (point 3): container / shared-container / aircraft size limits — read by everyone signed in, changed in Settings. */
export const GET = route(async (req) => listCargoLimits(await requireActor(req)));
export const POST = route(async (req) => saveCargoLimit(await requireActor(req), await body(req)));
