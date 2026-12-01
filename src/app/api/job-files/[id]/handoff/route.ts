import { requireActor } from '@/server/auth';
import { doReceived, docsCleared, takeJob } from '@/server/handlers';
import { bad } from '@/server/db';
import { route, body } from '@/server/http';
/** Ops → Documentation (DO received) and Documentation → Ops (cleared). */
export const POST = route(async (req, { params }) => {
  const a = await requireActor(req);
  const b = await body(req);
  if (b.what === 'do_received') return doReceived(a, params.id, b);
  if (b.what === 'cleared') return docsCleared(a, params.id, b);
  if (b.what === 'take_ops' || b.what === 'take_docs') return takeJob(a, params.id, b.what === 'take_ops' ? 'ops' : 'docs');   // 1 Dec: from the team queue
  throw bad('Unknown step');
});
