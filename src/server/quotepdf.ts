/**
 * 23 Nov — the quotation as a real PDF, made by RFS CRM (no "Print → Save as PDF" by hand): the same customer copy as the
 * print page — logo, company, customer, route, cargo, the charges table (one per route option) with the total, scope,
 * exclusions, terms, payment, remarks. Selling only: built from customerCopy(), which never returns cost or margin.
 * Attached by itself when the quotation is emailed from Outlook; also "Download PDF".
 */
import { PDFDocument, PDFFont, PDFPage, PDFString, StandardFonts, rgb } from 'pdf-lib';
import { Actor } from './auth';
import { customerCopy } from './quotations';
import { LOGO_PNG_B64, LOGO_SIZE } from './brandLogo';
import { detailRows, viaOf } from '../lib/jobfileRules';
import { ratesText, sectionsOf } from '../lib/quoteView';
import { one } from './db';

const SOFT = rgb(0.93, 0.95, 0.98), ACCENT = rgb(0.85, 0.55, 0.13);
const NAVY = rgb(0.118, 0.227, 0.373), GREY = rgb(0.38, 0.42, 0.47), LINE = rgb(0.85, 0.87, 0.9), HEAD = rgb(0.95, 0.96, 0.98), BLACK = rgb(0.1, 0.1, 0.12);
const W = 595.28, H = 841.89, M = 42;
const money = (n: unknown) => Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 5 Dec: on customer documents that need no signature or stamp (same words everywhere). */
export const DIGITAL_NOTE = 'This is a digitally printed document. No signature is required.';
const fmtDate = (v: unknown) => { const d = v ? new Date(String(v).slice(0, 10) + 'T00:00:00') : null; return d && !isNaN(+d) ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : ''; };

export async function quotationPdf(actor: Actor, id: string, pick?: unknown, preview = false): Promise<{ bytes: Uint8Array; filename: string; quote_no: string }> {
  const d: any = await customerCopy(actor, id, 'pdf', pick, preview);
  // 4 Dec: the signature picture of the person who made the quotation (the same one as on their emails)
  const sig = await one(`select s.mime, s.data, s.width, s.height from user_signatures s join quotations x on x.created_by = s.user_id where x.id = $1`, [id]);
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Quotation ${d.quote_no}`); pdf.setAuthor(d.company.company_name || 'Reliance Freight Systems'); pdf.setCreator('RFS CRM');
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await pdf.embedPng(Buffer.from(LOGO_PNG_B64, 'base64'));
  // the standard PDF fonts know Western characters only: anything else is written plainly instead of breaking the file
  const safe = (f: PDFFont, s: unknown) => [...String(s ?? '').replace(/→/g, 'to').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\r/g, '')]
    .map((ch) => { if (ch === '\n') return ch; try { f.encodeText(ch); return ch; } catch { return '?'; } }).join('');
  let page: PDFPage = pdf.addPage([W, H]), y = H - M;
  // 5 Dec: the footer goes on every page once the document is finished, so it can say "Page 1 of 3":
  //   the digital-document line (centred), then the company · REVISED · quotation no. and page number. Content stops above it.
  const BOTTOM = 70;
  const footers = () => {
    const pages = pdf.getPages(), italic = font;
    pages.forEach((pg, i) => {
      pg.drawLine({ start: { x: M, y: 48 }, end: { x: W - M, y: 48 }, thickness: 0.5, color: LINE });
      const note = DIGITAL_NOTE; pg.drawText(note, { x: (W - italic.widthOfTextAtSize(note, 7.5)) / 2, y: 37, size: 7.5, font: italic, color: GREY });
      pg.drawText(safe(font, d.company.company_name || 'Reliance Freight Systems'), { x: M, y: 24, size: 8, font, color: GREY });
      if (d.revision) { const r = `REVISED QUOTATION · Revision ${d.revision.no}`; pg.drawText(r, { x: (W - bold.widthOfTextAtSize(r, 8)) / 2, y: 24, size: 8, font: bold, color: ACCENT }); }
      const pn = safe(font, `${d.quote_no}${d.revision ? ` Rev. ${d.revision.no}` : ''} · Page ${i + 1} of ${pages.length}`);
      pg.drawText(pn, { x: W - M - font.widthOfTextAtSize(pn, 8), y: 24, size: 8, font, color: GREY });
    });
  };
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  let cont = '';                                                // "Option 2 (continued)" when a table goes on to the next page
  const nextPage = () => { newPage(); if (cont) { page.drawText(safe(bold, cont), { x: M, y, size: 9, font: bold, color: GREY }); y -= 16; } };
  const room = (h: number) => { if (y - h < BOTTOM) nextPage(); };
  const wrap = (f: PDFFont, text: unknown, size: number, width: number) => {
    const out: string[] = [];
    for (const para of safe(f, text).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const t = line ? `${line} ${word}` : word;
        if (f.widthOfTextAtSize(t, size) <= width) line = t;
        else { if (line) out.push(line); line = word; while (f.widthOfTextAtSize(line, size) > width && line.length > 1) { let k = line.length; while (k > 1 && f.widthOfTextAtSize(line.slice(0, k), size) > width) k--; out.push(line.slice(0, k)); line = line.slice(k); } }
      }
      out.push(line);
    }
    return out;
  };
  const text = (s: unknown, x: number, size = 9.5, f: PDFFont = font, color = BLACK) => page.drawText(safe(f, s), { x, y, size, font: f, color });
  const para = (s: unknown, x: number, width: number, size = 9.5, f: PDFFont = font, color = BLACK, lead = 1.35) => {
    for (const l of wrap(f, s, size, width)) { room(size * lead); page.drawText(l, { x, y, size, font: f, color }); y -= size * lead; }
  };

  // ---- top: logo + company
  const lw = 190, lh = lw * LOGO_SIZE.h / LOGO_SIZE.w;
  page.drawImage(logo, { x: M, y: y - lh, width: lw, height: lh });
  const c = d.company;
  let cy = y - 2;
  for (const [s, f] of [[c.company_name, bold], [c.company_address, font], [[c.company_phone, c.company_email].filter(Boolean).join(' · '), font], [c.company_trn ? `TRN ${c.company_trn}` : '', font]] as [string, PDFFont][]) {
    if (!s) continue;
    for (const l of wrap(f, s, 8.5, 220)) { page.drawText(l, { x: W - M - f.widthOfTextAtSize(l, 8.5), y: cy - 8.5, size: 8.5, font: f, color: GREY }); cy -= 11.5; }
  }
  y = Math.min(y - lh, cy) - 22;
  // 4 Dec: a revised quotation says so at the top, in its own colour band (never on the original)
  if (d.revision) {
    y -= 8;                                                     // clear of the logo
    const tag = 'REVISED QUOTATION', tw = bold.widthOfTextAtSize(tag, 16);
    page.drawRectangle({ x: M, y: y - 6, width: tw + 20, height: 26, color: ACCENT });
    page.drawText(tag, { x: M + 10, y: y + 1, size: 16, font: bold, color: rgb(1, 1, 1) });
    const r = `Revision ${d.revision.no} · ${fmtDate(d.revision.date)}`;
    page.drawText(r, { x: W - M - bold.widthOfTextAtSize(r, 10.5), y: y + 3, size: 10.5, font: bold, color: ACCENT });
  } else text('QUOTATION', M, 18, bold, NAVY);
  y -= 10;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.2, color: NAVY }); y -= 18;
  // 8 Dec (point 4): a draft preview / a quotation past its validity says so plainly at the top
  if (d.stamp) {
    const st = safe(bold, String(d.stamp)), red = rgb(0.75, 0.15, 0.15);
    page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 22, borderColor: red, borderWidth: 1.2, color: rgb(1, 0.95, 0.95) });
    page.drawText(st, { x: (W - bold.widthOfTextAtSize(st, 11)) / 2, y: y + 1, size: 11, font: bold, color: red });
    y -= 30;
  }

  // ---- customer (left) and quotation facts (right)
  const top = y;
  text('To', M, 8, font, GREY); y -= 12;
  const CW = W - 2 * M - 230;                                   // the customer's block never runs into the facts on the right
  para(d.customer.name, M, CW, 10.5, bold);
  if (d.customer.contact) para(`Attn: ${d.customer.contact}`, M, CW, 9);
  if (d.customer.address) para(d.customer.address, M, CW, 9, font, GREY);
  if (d.customer.trn) para(`TRN ${d.customer.trn}`, M, CW, 9, font, GREY);
  const left = y; y = top;
  const facts: [string, string][] = [['Quotation no.', d.revision ? `${d.quote_no} Rev. ${d.revision.no}` : d.quote_no], ['Date', fmtDate(d.date)],
    ...(d.revision ? [['Revised on', fmtDate(d.revision.date)] as [string, string]] : []), ['Valid until', fmtDate(d.valid_until)], ...(d.enquiry_reference ? [['Your reference', d.enquiry_reference] as [string, string]] : [])];
  for (const [k, v] of facts) { text(k, W - M - 210, 9, font, GREY); for (const l of wrap(bold, v, 9.5, 110)) { page.drawText(l, { x: W - M - 110, y, size: 9.5, font: bold, color: BLACK }); y -= 13; } y -= 1; }
  y = Math.min(left, y) - 10;

  // ---- shipment
  const cargo = [d.cargo_description, d.packages && `${d.packages} packages`, d.gross_weight_kg && `${Number(d.gross_weight_kg).toLocaleString('en-US')} kg`,
    d.volume_cbm && `${Number(d.volume_cbm)} CBM`, d.chargeable_weight_kg && `chargeable ${Number(d.chargeable_weight_kg).toLocaleString('en-US')} kg`].filter(Boolean).join(' · ');
  const ship: [string, string][] = [['Service', [d.service_name, d.direction_name].filter(Boolean).join(' · ')],
    ...((d.origin || d.destination) ? [['Route', [d.origin, d.destination].filter(Boolean).join(' to ') + (d.via ? ` via ${d.via}` : '')] as [string, string]] : []), ...(cargo ? [['Cargo', cargo] as [string, string]] : [])];
  const shipH = ship.reduce((h, [, v]) => h + wrap(font, v, 9.5, W - 2 * M - 90).length * 13, 0) + 14;
  room(shipH);
  page.drawRectangle({ x: M, y: y - shipH + 8, width: W - 2 * M, height: shipH, color: HEAD });
  y -= 6;
  for (const [k, v] of ship) { text(k, M + 10, 9, font, GREY); const ls = wrap(font, v, 9.5, W - 2 * M - 90); for (const l of ls) { page.drawText(l, { x: M + 80, y, size: 9.5, font, color: BLACK }); y -= 13; } }
  y -= 18;
  // a small, quiet route drawing: origin ● - - - (ship / plane / truck) - - - ● destination; 7 Dec: with a transhipment,
  // origin ● - - (ship) - - ◆ via Colombo - - - ● destination
  if (d.origin || d.destination) {
    room(44);
    const x1 = M + 8, x2 = W - M - 8, ly = y - 12;
    const vx = d.via ? x1 + (x2 - x1) * 0.62 : null;                 // the via stop, a little past the middle
    const mid = vx ? (x1 + vx) / 2 : (x1 + x2) / 2;                  // the ship sails the first leg
    page.drawCircle({ x: x1, y: ly, size: 3.2, color: NAVY }); page.drawCircle({ x: x2, y: ly, size: 3.2, borderColor: NAVY, borderWidth: 1.2 });
    page.drawLine({ start: { x: x1 + 6, y: ly }, end: { x: mid - 22, y: ly }, thickness: 1, color: GREY, dashArray: [3, 3] });
    page.drawLine({ start: { x: mid + 22, y: ly }, end: { x: x2 - 6, y: ly }, thickness: 1, color: GREY, dashArray: [3, 3] });
    if (vx) {
      page.drawSvgPath('M 0 -4.5 L 4.5 0 L 0 4.5 L -4.5 0 Z', { x: vx, y: ly, color: ACCENT });   // a small diamond: the transhipment port
      const vt = safe(bold, `via ${d.via}`);
      page.drawText(vt, { x: vx - bold.widthOfTextAtSize(vt, 8) / 2, y: ly + 8, size: 8, font: bold, color: ACCENT });
    }
    const mode = /air/i.test(String(d.service_name)) ? 'air' : /land|road|truck|pickup|delivery/i.test(String(d.service_name)) ? 'land' : 'sea';
    // drawn in SVG coordinates (y goes down): the deck / road is at 0
    const icon = mode === 'air' ? 'M -12 -2 L 12 -2 L 16 0 L 12 2 L -12 2 Z M -1 -2 L 6 -2 L -5 -12 L -9 -12 Z M -1 2 L 6 2 L -5 12 L -9 12 Z M -12 -2 L -9 -2 L -13 -8 L -16 -8 Z'
      : mode === 'land' ? 'M -15 -11 L 4 -11 L 4 -2 L -15 -2 Z M 5 -8 L 11 -8 L 15 -4 L 15 -2 L 5 -2 Z'
      : 'M -16 0 L 16 0 L 12 6 L -12 6 Z M -10 0 L -10 -6 L -2 -6 L -2 0 Z M 0 0 L 0 -6 L 8 -6 L 8 0 Z M 2 -6 L 2 -11 L 6 -11 L 6 -6 Z';
    page.drawRectangle({ x: mid - 22, y: ly - 10, width: 44, height: 20, color: rgb(1, 1, 1) });   // the dashed line stops around the picture
    page.drawSvgPath(icon, { x: mid, y: ly + 3, color: NAVY });
    if (mode === 'land') for (const wx of [-10, 0, 10]) page.drawCircle({ x: mid + wx, y: ly + 1, size: 2.2, color: NAVY });
    const o = safe(font, d.origin ?? ''), t = safe(font, d.destination ?? '');
    page.drawText(o, { x: x1 - 3, y: ly - 14, size: 8, font, color: GREY });
    page.drawText(t, { x: x2 + 3 - font.widthOfTextAtSize(t, 8), y: ly - 14, size: 8, font, color: GREY });
    y -= 48;
  }

  // ---- charges: one table per route option, each with its total
  const R = W - M - 6;                                          // the right edge every amount lines up on
  const cols = [{ k: 'description', w: W - 2 * M - 276, a: 'l', t: 'Description' }, { k: 'unit_name', w: 80, a: 'l', t: 'Charged' }, { k: 'quantity', w: 34, a: 'r', t: 'Qty' },
    { k: 'rate', w: 72, a: 'r', t: 'Rate' }, { k: 'amount', w: 90, a: 'r', t: 'Amount' }];
  const tables = d.options ?? [{ option_no: null, lines: d.lines, total: d.total, totals: d.totals, details: d.details }];
  // migration 044: our local charges under their own heading; "if applicable" lines after the total, not counted in it
  const withNote = (l: any) => (l.note ? `${l.description} (${l.note})` : l.description);
  const rows = (ls: any[]) => {
    for (const l of ls) {
      const cells: Record<string, string> = { description: withNote(l), unit_name: l.unit_name ?? '', quantity: String(Number(l.quantity)), rate: money(l.rate), amount: `${l.currency} ${money(l.amount)}` };
      const desc = wrap(font, cells.description, 9.5, cols[0].w - 10);
      const h = (desc.length - 1) * 12 + 19;                    // 6 above the letters, 6 below, the same on every row
      if (y - h < BOTTOM) { nextPage(); headRow(); }
      let x = M + 6;
      for (const col of cols) {
        if (col.k === 'description') desc.forEach((l2, i) => page.drawText(l2, { x, y: y - i * 12, size: 9.5, font, color: BLACK }));
        else { const s2 = safe(font, cells[col.k]); page.drawText(s2, { x: col.a === 'r' ? x + col.w - 12 - font.widthOfTextAtSize(s2, 9.5) : x, y, size: 9.5, font, color: BLACK }); }
        x += col.w;
      }
      page.drawLine({ start: { x: M, y: y - (desc.length - 1) * 12 - 6 }, end: { x: W - M, y: y - (desc.length - 1) * 12 - 6 }, thickness: 0.5, color: LINE });
      y -= h;
    }
  };
  const subHead = (t: string) => { room(26); y -= 2; page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 19, color: HEAD }); page.drawText(safe(bold, t), { x: M + 6, y: y, size: 9, font: bold, color: NAVY }); y -= 21; };
  let headRow = () => {};
  // 9 Dec: the option's POL, POD, carrier, transit, free days, ETD, ETA and validity as a small table; the routing on its own row under it
  const detailTable = (det: any) => {
    const all = detailRows(det);
    if (!all.length) return;
    const routing = all.find(([k]) => k === 'Routing')?.[1], cells = all.filter(([k]) => k !== 'Routing'), TW = W - 2 * M;
    const cw = cells.length ? TW / cells.length : TW;
    const vals = cells.map(([, v]) => wrap(bold, v, 8.5, cw - 10));
    const vh = (cells.length ? Math.max(...vals.map((l) => l.length)) * 11 + 9 : 0);
    const rl = routing ? wrap(font, routing, 8.5, TW - 70) : [];
    room(16 + vh + rl.length * 11 + 12);
    if (cells.length) {
      page.drawRectangle({ x: M, y: y - 5, width: TW, height: 16, color: HEAD });
      cells.forEach(([k], i) => page.drawText(k, { x: M + i * cw + 6, y, size: 7.5, font, color: GREY }));
      y -= 16;
      vals.forEach((ls, i) => ls.forEach((l, j) => page.drawText(l, { x: M + i * cw + 6, y: y - j * 11, size: 8.5, font: bold, color: BLACK })));
      y -= vh - 5;
      page.drawLine({ start: { x: M, y: y + 4 }, end: { x: W - M, y: y + 4 }, thickness: 0.5, color: LINE });
    }
    if (rl.length) {
      y -= 8;
      page.drawText('Routing', { x: M + 6, y, size: 7.5, font, color: GREY });
      rl.forEach((l, j) => page.drawText(l, { x: M + 64, y: y - j * 11, size: 8.5, font, color: BLACK }));
      y -= (rl.length - 1) * 11 + 7;
      page.drawLine({ start: { x: M, y: y + 1 }, end: { x: W - M, y: y + 1 }, thickness: 0.5, color: LINE });
    }
    y -= 12;
  };
  // 9 Dec: the customer's Accept / Reject / Negotiate buttons (the same links as in the email) — only on a quotation that is out
  const live = !preview && !d.stamp && ['approved', 'sent'].includes(d.status);
  const links = live ? await (await import('./quoteanswers')).answerLinks(id, d.version_no ?? 1, d.options ? d.options.map((o: any) => o.id) : [null]) : {};
  const answerButtons = (o: any) => {
    const url = links[o.option_no ? o.id : 'main'];
    if (!url) return;
    room(40); y -= 2;
    page.drawText('Reply to this quotation online:', { x: M, y, size: 8, font, color: GREY }); y -= 22;
    let x = M;
    for (const [k, t, col] of [['accepted', 'Accept', rgb(0.133, 0.329, 0.239)], ['rejected', 'Reject', rgb(0.608, 0.173, 0.173)], ['negotiate', 'Negotiate', NAVY]] as const) {
      const label = `${t}${d.options?.length > 1 ? ` option ${o.option_no}` : ''}`, bw = bold.widthOfTextAtSize(label, 9) + 24;
      page.drawRectangle({ x, y: y - 6, width: bw, height: 20, color: col });
      page.drawText(label, { x: x + 12, y, size: 9, font: bold, color: rgb(1, 1, 1) });
      // a link over the button: opens the answer page in the browser
      page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [x, y - 6, x + bw, y + 14], Border: [0, 0, 0],
        A: { Type: 'Action', S: 'URI', URI: PDFString.of(`${url}?a=${k}`) } })));
      x += bw + 8;
    }
    y -= 20;
  };
  for (const o of tables) {
    if (o.option_no) {
      room(60); y -= 4;
      const tag = o.revised && d.revision ? `Revised in revision ${d.revision.no}` : '';
      if (tag) page.drawText(tag, { x: W - M - bold.widthOfTextAtSize(tag, 8.5), y, size: 8.5, font: bold, color: ACCENT });
      para(`Option ${o.option_no}: ${[o.pol, o.pod].filter(Boolean).join(' to ')}${viaOf(o.details?.routing) ? ` via ${viaOf(o.details?.routing)}` : ''}${o.label ? ` — ${o.label}` : ''}${o.selected ? ' (chosen)' : ''}`, M, W - 2 * M - (tag ? 140 : 0), 10.5, bold, NAVY, 1.3);
      y -= 2; }
    detailTable(o.details);
    cont = o.option_no ? `Option ${o.option_no} (continued)` : 'Charges (continued)';
    headRow = () => { room(22); page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 20, color: NAVY });
      let x = M + 6; for (const col of cols) { const s2 = col.t; page.drawText(s2, { x: col.a === 'r' ? x + col.w - 12 - bold.widthOfTextAtSize(s2, 8.5) : x, y: y, size: 8.5, font: bold, color: rgb(1, 1, 1) }); x += col.w; } y -= 21; };
    headRow();
    // 4 Dec: origin charges, freight and local charges each in their own block with a subtotal (when there is more than one)
    const secs = sectionsOf(o.lines);
    for (const sec of secs) {
      if (secs.length > 1) subHead(sec.title);
      rows(sec.lines);
      if (secs.length > 1) for (const b of sec.subtotal) {
        room(18); y -= 3; const k = `${sec.title.replace(/ \(.*\)$/, '')} total`, v = `${b.currency} ${money(b.amount)}`;
        page.drawText(k, { x: R - 110 - bold.widthOfTextAtSize(k, 9), y, size: 9, font: bold, color: GREY });
        page.drawText(v, { x: R - bold.widthOfTextAtSize(v, 9.5), y, size: 9.5, font: bold, color: BLACK }); y -= 19; }
    }
    // 4 Dec (point 9): a total per currency in a soft box; one total in the quotation's currency at the stated rate, if chosen
    const tl: [string, string, boolean][] = o.totals.by_currency.map((b: any) => [`${o.option_no ? `Option ${o.option_no} total` : 'Total'}${o.totals.by_currency.length > 1 ? ` in ${b.currency}` : ''}`, `${b.currency} ${money(b.amount)}`, true]);
    if (o.totals.consolidated) tl.push([`All in ${o.totals.consolidated.currency}`, `${o.totals.consolidated.currency} ${money(o.totals.consolidated.amount)}`, false]);
    const rates = o.totals.consolidated ? safe(font, `at ${ratesText(o.totals)}`) : '';
    const bh = tl.length * 16 + (rates ? 12 : 0) + 6;
    if (y - bh - 14 < BOTTOM) nextPage();                         // the totals never stand alone without saying whose they are
    y -= 6;
    page.drawRectangle({ x: W - M - 300, y: y - bh + 12, width: 300, height: bh, color: SOFT });
    for (const [k, v, strong] of tl) {
      const f = strong ? bold : font, sz = strong ? 10.5 : 8.5, col = strong ? NAVY : GREY, ks = safe(f, k);
      page.drawText(ks, { x: R - 110 - f.widthOfTextAtSize(ks, sz), y, size: sz, font: f, color: col });
      page.drawText(v, { x: R - f.widthOfTextAtSize(v, strong ? 11 : 9), y, size: strong ? 11 : 9, font: f, color: col });
      y -= 16;
    }
    if (rates) { page.drawText(rates, { x: R - font.widthOfTextAtSize(rates, 7.5), y: y + 4, size: 7.5, font, color: GREY }); y -= 12; }
    y -= 14;
    cont = '';
    const extra = o.lines.filter((l: any) => l.optional);
    if (extra.length) { subHead('If applicable (not included in the total)'); rows(extra); y -= 6; }
    answerButtons(o);
    y -= 4;
  }
  if (d.options?.length > 1) para('Please tell us which option you choose.', M, W - 2 * M, 9, font, GREY);
  if (c.quote_vat_note) para(c.quote_vat_note, M, W - 2 * M, 9.5, bold, NAVY);
  y -= 6;
  // ---- terms
  for (const [title, body] of [['Scope of service', d.scope], ['Exclusions', d.exclusions], ['Terms and conditions', d.terms], ['Payment / commercial conditions', d.payment_terms], ['Additional remarks', d.additional_remarks]] as [string, string][]) {
    if (!body) continue;
    room(30); text(title, M, 10, bold, NAVY); y -= 14;
    para(body, M, W - 2 * M, 9, font, BLACK); y -= 8;
  }
  // the same sign-off as our emails: "Thanks and Regards," and the signature picture (or the name when there is none)
  room(30); y -= 6;
  text('Thanks and Regards,', M, 9.5, font, BLACK); y -= 14;
  const img = sig ? await (sig.mime === 'image/png' ? pdf.embedPng(sig.data) : pdf.embedJpg(sig.data)).catch(() => null) : null;
  if (img) { const w = Math.min(220, sig.width), h = sig.height * (w / sig.width); room(h + 6); page.drawImage(img, { x: M, y: y - h + 8, width: w, height: h }); y -= h + 4; }
  else { para(d.prepared_by, M, W - 2 * M, 10, bold, NAVY); if (d.prepared_by_email && !String(d.prepared_by_email).endsWith('.local')) para(d.prepared_by_email, M, W - 2 * M, 9, font, GREY);
    para(d.company.company_name || 'Reliance Freight Systems', M, W - 2 * M, 9, font, GREY); }
  footers();
  return { bytes: await pdf.save(), filename: `Quotation ${d.quote_no}.pdf`.replace(/[\\/:*?"<>|]/g, '-'), quote_no: d.quote_no };
}
