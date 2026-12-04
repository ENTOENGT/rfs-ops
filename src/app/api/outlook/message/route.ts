import { requireActor } from '@/server/auth';
import { messageFile, viewMessage } from '@/server/mailview';
import { route, params } from '@/server/http';
export const dynamic = 'force-dynamic';
/** 4 Dec (point 3): GET ?inbox_id= or ?email_id= — the email to show inside the CRM; &file= — one of its files. */
export const GET = route(async (req) => {
  const a = await requireActor(req);
  const p = params(req);
  return p.file ? messageFile(a, p, p.file) : viewMessage(a, p);
});
