/**
 * 7 Dec (point 1): a delivery / pickup address must come from what the customer asks, never from their email signature
 * (their own office address under "Best regards"). The AI is told so; this check makes sure of it.
 */

const SIGN_OFF = /^\s*(best\s+regards|kind\s+regards|warm\s+regards|regards|thanks\s*(&|and)\s*regards|thanks|thank\s+you|many\s+thanks|best|sincerely|yours\s+(sincerely|faithfully|truly)|cheers|br)\b[,.!]*\s*$/im;

/** The email split at its last sign-off line: what the customer wrote, and the signature under it ('' when there is none). */
export function splitSignature(text: string): { body: string; signature: string } {
  const t = String(text ?? '').replace(/\r/g, '');
  const lines = t.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (SIGN_OFF.test(lines[i]) && lines.length - i <= 25) return { body: lines.slice(0, i).join('\n'), signature: lines.slice(i).join('\n') };
  }
  return { body: t, signature: '' };
}

const words = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, ' ').split(' ').filter((w) => w.length >= 3);

/**
 * Is this address (as the AI gave it) the one in the signature, and not in what the customer wrote above it?
 * Most of its words in the signature and few of them in the body = taken from the signature.
 */
export function fromSignature(address: string | null | undefined, text: string): boolean {
  const a = words(address ?? '');
  if (a.length < 2) return false;
  const { body, signature } = splitSignature(text);
  if (!signature) return false;
  const inSig = new Set(words(signature)), inBody = new Set(words(body));
  const sig = a.filter((w) => inSig.has(w)).length / a.length;
  const bod = a.filter((w) => inBody.has(w)).length / a.length;
  return sig >= 0.6 && bod < 0.5;
}
