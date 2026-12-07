import { requireActor } from '@/server/auth';
import { addLeftOption, addSplitUp, applyQuote, dismissQuote } from '@/server/quotereader';
import { route, body } from '@/server/http';
/** AI part B: { action: 'apply', rate: {...checked values}, use_charges } saves the rate on the request; { action: 'dismiss' }. */
export const POST = route(async (req, { params }) => {
  const actor = await requireActor(req);
  const b = await body(req);
  // 27 Nov: { action: 'split_up' } adds the vendor's charge lines to a rate saved without them
  // 7 Dec: { action: 'add_option', option: n } adds a vendor's option that was not ticked when the rate was saved
  return b.action === 'dismiss' ? dismissQuote(actor, params.id) : b.action === 'split_up' ? addSplitUp(actor, params.id)
    : b.action === 'add_option' ? addLeftOption(actor, params.id, b) : applyQuote(actor, params.id, b);
});
