import { requireActor } from '@/server/auth';
import { emailEml, emailSend } from '@/server/emails';
import { route, body } from '@/server/http';
export const dynamic = 'force-dynamic';
/** Outlook Step 2: send a prepared email from the signed-in person's own Outlook. 7 Dec: { eml: true } → the same email as a file
 *  that opens in the Outlook program, formatted (for "Open in my email"). */
export const POST = route(async (req) => { const a = await requireActor(req), b = await body(req); return b.eml ? emailEml(a, b) : emailSend(a, b); });
