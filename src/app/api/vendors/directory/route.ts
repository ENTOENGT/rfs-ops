import { requireActor } from '@/server/auth';
import { vendorDirectory } from '@/server/agents';
import { route } from '@/server/http';
export const dynamic = 'force-dynamic';
/** 7 Dec (point 5): the vendors for the country-wise picker. */
export const GET = route(async (req) => vendorDirectory(await requireActor(req)));
