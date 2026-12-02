// Square tells Scope what happened to an invoice copy (v209): paid, part
// paid, cancelled. A payment marks the Scope invoice paid by card through
// Square, and devices pick it up on their next sync.
//
// NO SUPABASE LOGIN: Square's servers cannot present one, so verify_jwt is
// off for this function (supabase/config.toml). The credential is Square's
// signature instead: x-square-hmacsha256-signature is the base64 HMAC-SHA256
// of the notification URL followed by the exact raw body, keyed with the
// subscription's signature key. It is checked against the raw body BEFORE
// anything is parsed; a missing or wrong one is a 401 and nothing is logged
// about it. Each event is handled once (square_webhook_events, by event_id),
// because Square sends again for up to a day if it does not hear back.
//
// Everything that decides something is in ../_shared/square-invoice.js
// (handleWebhook, eventChange), which the browser test suite runs.
//
// Secrets (Tal sets these himself in Supabase):
//   SQUARE_WEBHOOK_SIGNATURE_KEY   from the webhook subscription in Square
//   SQUARE_WEBHOOK_URL             optional: the address given to Square, if
//                                  not https://aleadvxqoqmfxtqpiikd.supabase.co/functions/v1/square-webhook
//   SQUARE_ORG_ID                  REQUIRED: the business whose Square account
//                                  this is (v209 review). Only that business's
//                                  invoices are looked up or changed here.
//   SUPABASE_SERVICE_ROLE_KEY      provided by the platform; used here only
//
// Deploy with ALL its imports: ../_shared/square-invoice.js.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { DEFAULT_WEBHOOK_URL, handleWebhook, readBodyCapped } from '../_shared/square-invoice.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const SIGNATURE_KEY = (Deno.env.get('SQUARE_WEBHOOK_SIGNATURE_KEY') || '').trim();
const WEBHOOK_URL = (Deno.env.get('SQUARE_WEBHOOK_URL') || '').trim() || DEFAULT_WEBHOOK_URL;
const SQUARE_ORG_ID = (Deno.env.get('SQUARE_ORG_ID') || '').trim();
const MAX_BODY = 256 * 1024;

const reply = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply({ error: 'POST only' }, 405);
  // Read no further than MAX_BODY bytes (v209 review: the whole body was read
  // before its size was looked at), and kept as the bytes that arrived: the
  // signature is over those exact bytes.
  const got = await readBodyCapped(req.body, MAX_BODY, req.headers.get('content-length'));
  if (got.tooLarge) return reply({ error: 'Too large.' }, 413);
  const raw = got.bytes;
  // Not set up: 503, so Square keeps the event and sends it again later.
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !SQUARE_ORG_ID) return reply({ error: 'Not set up.' }, 503);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const store = {
    // true when this event has not been seen before.
    claim: async (eventId: string, type: string) => {
      const { data, error } = await admin.from('square_webhook_events')
        .upsert({ event_id: eventId, event_type: type.slice(0, 80) }, { onConflict: 'event_id', ignoreDuplicates: true })
        .select('event_id');
      if (error) throw new Error('claim failed');
      return Array.isArray(data) && data.length > 0;
    },
    release: async (eventId: string) => { await admin.from('square_webhook_events').delete().eq('event_id', eventId); },
    findBySquareId: async (squareInvoiceId: string) => {
      const { data, error } = await admin.from('invoices')
        .select('id, org_id, status, paid_at, paid_method, line_items, gst_registered, square_invoice_id, square_status, square_version, square_public_url, square_error')
        .eq('square_invoice_id', squareInvoiceId).eq('org_id', SQUARE_ORG_ID).maybeSingle();
      if (error) throw new Error('read failed');
      return data || null;
    },
    update: async (row: { id: string; org_id: string }, patch: Record<string, unknown>) => {
      const { error } = await admin.from('invoices').update(patch).eq('id', row.id).eq('org_id', SQUARE_ORG_ID);
      if (error) throw new Error('write failed');
    },
  };

  try {
    const result = await handleWebhook({
      rawBody: raw,
      signature: req.headers.get('x-square-hmacsha256-signature') || '',
      url: WEBHOOK_URL,
      key: SIGNATURE_KEY,
      store,
      nowMs: Date.now(),
    });
    if (result.status === 500) console.error('[square-webhook] an event could not be recorded; Square will send it again.');
    return reply(result.body, result.status);
  } catch (_e) {
    // Nothing from the request is logged: it may carry a client's details.
    console.error('[square-webhook] failed.');
    return reply({ error: 'Could not record it.' }, 500);
  }
});
