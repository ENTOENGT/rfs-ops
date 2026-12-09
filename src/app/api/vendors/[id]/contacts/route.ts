import { requireActor } from '@/server/auth';
import { listAgentContacts, saveAgentContact } from '@/server/contacts';
import { route, body } from '@/server/http';
export const dynamic = 'force-dynamic';
// 9 Dec: an agent's contacts — list; add / change ({ id }) / remove ({ id, remove: true })
export const GET = route(async (req, { params }) => listAgentContacts(await requireActor(req), params.id));
export const POST = route(async (req, { params }) => saveAgentContact(await requireActor(req), params.id, await body(req)));
