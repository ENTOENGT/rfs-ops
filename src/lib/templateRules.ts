// Part G1: email templates and quotation terms — shared by the server and the screens.
// 11 Dec: the built-in texts made short and direct (greeting, one or two lines, the details, the action, Thanks and Regards).

/** Who an email goes to decides which details it may use: agents and carriers never get the customer's name or selling prices. */
export type EmailContext = 'vendor' | 'quotation' | 'shipment';

/** key, name, context, built-in subject, built-in body. Built-ins are used until a Commercials Manager saves a template. */
export const EMAIL_TEMPLATES: [string, string, EmailContext, string, string][] = [
  ['enquiry_ack', 'Enquiry acknowledgement', 'shipment', '{{ThreadSubject}}',
    '{{Greeting}}\n\nThank you for your enquiry.\n\nWe have received your request (our ref. {{EnquiryReference}}) and our team is working on it. We will update you shortly.\n\n{{Signature}}'],
  ['agent_rate_request', 'Agent rate request', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease share your best rates for the below shipment:\n\n{{RequestDetails}}\n{{ShipmentDetails}}\n\nKindly share your rates with transit time, free days and validity.\n{{NeededBy}}\n\n{{Signature}}'],
  // 7 Dec (point 11): the follow-up when the agent has not answered (two at most, only when due)
  ['agent_reminder', 'Reminder — rate request not answered', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nGentle reminder on our rate request {{RequestNumber}} (reminder {{ReminderNumber}}) for the below shipment.\n\n{{ShipmentDetails}}\n\nKindly share your rates at the earliest, or advise when we can expect them.\n\n{{Signature}}'],
  ['liner_rate_request', 'Direct shipping line rate request', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease share your best rates for the below shipment:\n\n{{RequestDetails}}\n{{ShipmentDetails}}\n\nKindly include ocean freight with surcharges, free days, transit time, sailing schedule and validity.\n{{NeededBy}}\n\n{{Signature}}'],
  ['booking_instruction', 'Booking instruction', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease proceed with the booking for the below shipment at your rate.\n\nConfirmed: {{BookedOption}}\n\n- Shipper (cargo collection): {{Shipper}}\n- Consignee: {{Consignee}}\n- Notify party: {{NotifyParty}}\n\n{{ShipmentDetails}}\n\nKindly send the booking confirmation with vessel, voyage, ETD, ETA and cut-off dates.\n\n{{Signature}}'],
  // 27 Nov: the booking confirmation differs from what we asked, or misses something
  ['booking_query', 'Booking confirmation — please check', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nThank you for the booking confirmation. Please check the below before we proceed:\n\n{{BookingQuestions}}\n\n{{ShipmentDetails}}\n\n{{Signature}}'],
  // 27 Nov: the cut-off / loading date has passed and no BL draft has come
  ['bl_release_instruction', 'BL release instruction', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease release the BL for booking {{BookingReference}} (BL {{BLNumber}}) as: {{BLRelease}}.\n\nKindly confirm once done.\n\n{{Signature}}'],
  ['bl_draft_followup', 'Loading status and BL draft', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease confirm the loading status of booking {{BookingReference}} (vessel {{VesselName}}, ETD {{ETD}}) and share the BL draft for our checking.\n\n{{Signature}}'],
  ['booking_followup', 'Booking confirmation follow-up', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nGentle reminder: we are awaiting your booking confirmation for the below shipment.\n\n{{ShipmentDetails}}\n\nKindly share it at the earliest.\n\n{{Signature}}'],
  ['vessel_details_request', 'Vessel details request', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease confirm the vessel, voyage, ETD, ETA and routing (direct or transshipment) for booking {{BookingReference}}.\n\n{{Signature}}'],
  // 26 Nov (Point 13): before booking, the vendor who gave the approved rate confirms space and rate
  ['availability_check', 'Space and rate confirmation', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nWe would like to proceed with your quotation for the below shipment. Please confirm space and rate are still available.\n\n{{AgreedRate}}\n\n{{ShipmentDetails}}\n\nKindly advise the vessel / flight, ETD and cut-off.\n\n{{Signature}}'],
  // 27 Nov: the customer asked to negotiate — ask the same vendor for a better rate
  ['target_rate_request', 'Rate revision (customer target)', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nThank you for your rate. To secure this shipment we need {{TargetRate}}.\n\nKindly review and share your best rate.\n\n{{AgreedRate}}\n\n{{ShipmentDetails}}\n\n{{Signature}}'],
  ['availability_followup', 'Next available sailing', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nNoted that the quoted space is not available. Please share the next available sailing or an alternative routing, with rate, transit time and validity.\n\n{{ShipmentDetails}}\n\n{{Signature}}'],
  ['prealert_followup', 'Pre-alert follow-up', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease share the pre-alert for booking {{BookingReference}} (vessel {{VesselName}}, ETD {{ETD}}) with the BL copy and container details.\n\n{{Signature}}'],
  ['bl_correction_request', 'BL correction request', 'vendor', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease amend BL {{BLNumber}} as below:\n\n{{CorrectionNotes}}\n\nKindly share the revised draft for approval.\n\n{{Signature}}'],
  ['quotation_submission', 'Quotation submission', 'quotation', '{{ThreadSubject}}',
    '{{Greeting}}\n\nThank you for your enquiry. Please find our quotation {{QuoteNumber}} below (PDF attached).\n\n{{ShipmentDetails}}\n\n{{Charges}}\n\nKindly confirm to proceed with the booking.\n\n{{Signature}}'],
  ['quotation_revision', 'Quotation revision', 'quotation', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease find our revised quotation {{QuoteNumber}} (version {{QuoteVersion}}) below (PDF attached).\n\n{{Charges}}\n\nKindly confirm to proceed with the booking.\n\n{{Signature}}'],
  ['quotation_followup', 'Quotation follow-up', 'quotation', '{{ThreadSubject}}',
    '{{Greeting}}\n\nFollowing up on our quotation {{QuoteNumber}} ({{Origin}} to {{Destination}}), valid until {{ValidUntil}}.\n\nKindly confirm if we may proceed with the booking, or let us know if you need any changes.\n\n{{Signature}}'],
  ['shipment_update', 'Shipment status update', 'shipment', '{{ThreadSubject}}',
    '{{Greeting}}\n\n{{UpdateText}}\n\n{{ShipmentDetails}}\n\n{{Signature}}'],
  ['bl_draft_to_customer', 'BL draft to customer', 'shipment', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease find attached the BL draft for booking {{BookingReference}} (vessel {{VesselName}} {{VoyageNumber}}, ETD {{ETD}}).\n\nKindly check and confirm, or advise any corrections.\n\n{{Signature}}'],
  ['bl_revised_to_customer', 'Revised BL draft to customer', 'shipment', '{{ThreadSubject}}',
    '{{Greeting}}\n\nPlease find attached the revised BL draft with your corrections.\n\nKindly check and confirm.\n\n{{Signature}}'],
  ['bl_final_confirmation', 'Final BL confirmation', 'shipment', '{{ThreadSubject}}',
    '{{Greeting}}\n\nThank you for confirming the BL draft. The final BL {{BLNumber}} will be issued accordingly.\n\nPlease confirm the BL release type:\n- Original BL\n- Telex release\n- Sea waybill\n\n{{Signature}}'],
  ['handover_notification', 'Handover notification', 'shipment', '{{ThreadSubject}}',
    '{{Greeting}}\n\nYour shipment is booked and handed over to our operations team.\n\nJob No.: {{OperationalJobNumber}} (please quote it with {{EnquiryReference}} in all correspondence)\n\n{{ShipmentDetails}}\n\n{{Signature}}'],
];
export const emailTemplateName = (k: string | null | undefined) => EMAIL_TEMPLATES.find((t) => t[0] === k)?.[1] ?? k ?? '';

/** placeholder, what it holds, which emails may use it */
export const PLACEHOLDERS: [string, string, EmailContext[]][] = [
  ['ThreadSubject', 'The fixed subject of this shipment: [ENQ…] tags and route', ['vendor', 'quotation', 'shipment']],
  ['EnquiryReference', 'Enquiry Ref, e.g. ENQ-IMP-26-00012', ['vendor', 'quotation', 'shipment']],
  ['ShippingReference', 'Shipping Ref (after the customer confirms)', ['vendor', 'quotation', 'shipment']],
  ['OperationalJobNumber', 'Job No. from the ERP (after handover)', ['vendor', 'quotation', 'shipment']],
  ['CustomerName', 'Customer name (never in emails to agents)', ['quotation', 'shipment']],
  ['CustomerReference', "Customer's own reference", ['quotation', 'shipment']],
  ['SalesmanName', 'Responsible Salesman', ['quotation', 'shipment']],
  ['CoordinatorName', 'Assigned Coordinator', ['vendor', 'quotation', 'shipment']],
  ['Origin', 'Origin', ['vendor', 'quotation', 'shipment']],
  ['Destination', 'Destination', ['vendor', 'quotation', 'shipment']],
  ['ShipmentMode', 'Sea FCL, Sea LCL, Air, Road', ['vendor', 'quotation', 'shipment']],
  ['CargoDetails', 'Cargo description, packages, weight, volume', ['vendor', 'quotation', 'shipment']],
  ['BookingReference', 'Carrier booking reference', ['vendor', 'quotation', 'shipment']],
  ['VesselName', 'Vessel or flight', ['vendor', 'quotation', 'shipment']],
  ['VoyageNumber', 'Voyage', ['vendor', 'quotation', 'shipment']],
  ['ETD', 'ETD', ['vendor', 'quotation', 'shipment']],
  ['ETA', 'ETA', ['vendor', 'quotation', 'shipment']],
  ['BLNumber', 'BL / AWB number', ['vendor', 'quotation', 'shipment']],
  ['ShipmentDetails', 'A block of the shipment facts (route, cargo, dates…)', ['vendor', 'quotation', 'shipment']],
  ['Greeting', '"Dear …," for the ticked recipient', ['vendor', 'quotation', 'shipment']],
  ['Signature', 'Your name, company, phone and email', ['vendor', 'quotation', 'shipment']],
  ['VendorName', 'Agent / carrier name', ['vendor']],
  ['BLRelease', 'How the BL is released (Original BL, Telex release, Sea waybill) as the customer confirmed', ['vendor', 'shipment']],
  ['RequestNumber', 'Rate / booking request number', ['vendor']],
  ['RequestDetails', 'What was asked of the agent', ['vendor']],
  ['NeededBy', '"We need your rate by …" line', ['vendor']],
  ['BookingQuestions', 'What differs from our booking request or is missing (read by the AI)', ['vendor']],
  ['BookedOption', 'The option the customer confirmed, with the agent\'s rate and their quote reference', ['vendor']],
  ['Shipper', 'Shipper / supplier for collection (from the customer)', ['vendor']],
  ['Consignee', 'Consignee (our customer unless they say otherwise)', ['vendor']],
  ['NotifyParty', 'Notify party (from the customer)', ['vendor']],
  ['TargetRate', 'The target rate the customer asked for (change it to the cost you need)', ['vendor']],
  ['AgreedRate', 'The agent\'s rate we agreed, with their quote reference', ['vendor']],
  ['RouteOption', 'The route option this request is for (Option 2 · Ningbo → Jebel Ali)', ['vendor']],
  ['CorrectionNotes', "The customer's BL corrections", ['vendor']],
  ['RouteOptions', 'The quoted route options with their totals', ['quotation']],
  ['QuoteNumber', 'Quotation number', ['quotation']],
  ['QuoteVersion', 'Quotation version', ['quotation']],
  ['Charges', 'Selling charges, one per line', ['quotation']],
  ['Total', 'Selling total with currency', ['quotation']],
  ['ValidUntil', 'Rates valid until', ['quotation']],
  ['Exclusions', '"Not included: …" line', ['quotation']],
  ['UpdateText', 'The opening line for the chosen update (departed, arrived…)', ['shipment']],
];
const PH = /\{\{\s*([A-Za-z]+)\s*\}\}/g;
/** Placeholders a template uses that do not exist, or that this kind of email may not use. */
export function badPlaceholders(text: string, ctx: EmailContext): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(PH)) {
    const p = PLACEHOLDERS.find(([k]) => k === m[1]);
    if (!p || !p[2].includes(ctx)) out.add(m[1]);
  }
  return [...out];
}
/** Fill the placeholders; the ones with no value yet are listed and left visible as [Name]. */
const OPTIONAL = new Set(['NeededBy', 'Exclusions', 'RouteOptions', 'RequestDetails']);
export function fillTemplate(text: string, vals: Record<string, string | null | undefined>) {
  const missing = new Set<string>();
  const out = text.replace(PH, (_, k: string) => {
    const v = vals[k];
    if (v === null || v === undefined || String(v).trim() === '') {
      if (OPTIONAL.has(k)) return '';          // 11 Dec: a line that is only there when it has something to say
      missing.add(k); return `[${k}]`;
    }
    return String(v);
  }).replace(/\n{3,}/g, '\n\n');
  return { text: out, missing: [...missing] };
}

/** Quotation terms: the five texts a template fills. */
export const TERM_FIELDS: [string, string][] = [['scope', 'Scope of services'], ['exclusions', 'Exclusions'], ['terms', 'Terms and conditions'],
  ['additional_remarks', 'Additional remarks'], ['payment_terms', 'Payment / commercial conditions']];
export const TEMPLATE_MODES: [string, string][] = [['sea', 'Sea'], ['air', 'Air'], ['road', 'Road']];
export const SHIPMENT_TYPES: [string, string][] = [['fcl', 'FCL'], ['lcl', 'LCL']];
/** sea_fcl → sea + fcl; air → air + null… */
export const modeParts = (mode: string | null | undefined): { mode: string | null; type: string | null } =>
  !mode ? { mode: null, type: null } : mode.startsWith('sea') ? { mode: 'sea', type: mode.endsWith('lcl') ? 'lcl' : mode.endsWith('fcl') ? 'fcl' : null }
    : { mode: mode.startsWith('air') ? 'air' : mode.startsWith('road') ? 'road' : mode, type: null };
