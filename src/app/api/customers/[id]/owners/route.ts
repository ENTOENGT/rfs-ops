import { requireActor } from '@/server/auth';
import { customerOwners, setCustomerCoordinator, setCustomerOwners } from '@/server/commercial';
import { route, body } from '@/server/http';
export const dynamic = 'force-dynamic';
export const GET = route(async (req, { params }) => customerOwners(await requireActor(req), params.id));
export const PUT = route(async (req, { params }) => setCustomerOwners(await requireActor(req), params.id, await body(req)));
// 10 Dec: the customer's Coordinator and the cover while they are away
export const POST = route(async (req, { params }) => setCustomerCoordinator(await requireActor(req), params.id, await body(req)));
