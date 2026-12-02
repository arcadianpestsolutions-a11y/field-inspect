// Copies a Scope invoice into Square (v209), cancels the copy, or fetches a
// fresh pay-online link. Signed-in callers only (verify_jwt stays on).
//
// Every decision is in ../_shared/square-invoice.js, which the browser test
// suite runs against a stubbed fetch. This file reads the secrets, works out
// who is calling, reads the invoice WITH THE CALLER'S OWN LOGIN (so the
// database's rules decide which invoices they may copy: the owner any, a
// technician those of their own jobs, migration 057; a subcontractor none,
// refused below as well) and writes Square's answer back on the row.
//
// Dormant until Tal sets SQUARE_ACCESS_TOKEN in Supabase: every action but
// 'status' answers "Square isn't set up yet." The token never leaves this
// function and is never echoed, logged or returned.
//
// Secrets (Tal sets these himself in Supabase, never in the app):
//   SQUARE_ACCESS_TOKEN            the Square app's production access token
//   SQUARE_WEBHOOK_SIGNATURE_KEY   only checked for being set here
//   SQUARE_LOCATION_ID             optional: which location, if there are several
//   SQUARE_ENVIRONMENT             optional: "sandbox" for Square's test site
//   SQUARE_WEBHOOK_URL             optional: the webhook address, if not the default
//   SQUARE_ORG_ID                  REQUIRED: the id of the business whose Square
//                                  account the token is (v209 review). Scope's
//                                  database holds more than one business; every
//                                  other business is refused everything here,
//                                  status included, and nothing goes to Square
//                                  for anyone until it is set.
//   SUPABASE_SERVICE_ROLE_KEY      provided by the platform
//
// Actions (POST JSON):
//   { action: 'status' }                         booleans only, for Settings
//   { action: 'push', invoiceId, issuing? }      copy, or copy again after a change
//   { action: 'cancel', invoiceId }              paid by cash/transfer in Scope
//   { action: 'refresh-link', invoiceId }        a current pay-online link
//   { action: 'sweep' }                          cancel copies of deleted invoices
//
// Deploy with ALL its imports: ../_shared/square-invoice.js, ../_shared/access.js.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { ACCESS_REFUSAL, callerAccess, mayUse } from '../_shared/access.js';
import {
  DEFAULT_WEBHOOK_URL, WORDS, cancelCopy, pushCopy, refreshLink, squareApi, squareOrgState, statusReport, sweepQueued,
} from '../_shared/square-invoice.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

const ENV = {
  token: (Deno.env.get('SQUARE_ACCESS_TOKEN') || '').trim(),
  webhookKeySet: !!(Deno.env.get('SQUARE_WEBHOOK_SIGNATURE_KEY') || '').trim(),
  locationId: (Deno.env.get('SQUARE_LOCATION_ID') || '').trim(),
  environment: (Deno.env.get('SQUARE_ENVIRONMENT') || '').trim().toLowerCase() === 'sandbox' ? 'sandbox' : 'production',
  webhookUrl: (Deno.env.get('SQUARE_WEBHOOK_URL') || '').trim() || DEFAULT_WEBHOOK_URL,
};
const SQUARE_ORG_ID = (Deno.env.get('SQUARE_ORG_ID') || '').trim();

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

// A Scope id: what DB.uid() makes, nothing that could be a filter.
const cleanId = (v: unknown) => {
  const s = String(v == null ? '' : v).trim();
  return /^[A-Za-z0-9_-]{1,80}$/.test(s) ? s : '';
};

// A database without migration 058 has no square_* columns.
const missingColumns = (e: { message?: string; code?: string } | null) =>
  !!e && (e.code === '42703' || e.code === 'PGRST204' || /square_|column .* does not exist/i.test(String(e.message || '')));

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SERVICE_ROLE_KEY) return json({ error: 'Scope\'s server is missing its own settings.' }, 500);

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: 'Not authenticated' }, 401);
    // A business's own people only: never a subcontractor (migration 048).
    const access = await callerAccess(userClient);
    if (!access) return json({ error: ACCESS_REFUSAL.unknown }, 503);
    if (!mayUse(access, 'business')) return json({ error: ACCESS_REFUSAL.business }, 403);

    const body = await req.json().catch(() => ({}));
    const action = String((body && body.action) || '');
    // One Square account, one business (v209 review): 'ok' only for the
    // business named in SQUARE_ORG_ID.
    const orgState = squareOrgState(SQUARE_ORG_ID, access.orgId);
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const square = ENV.token && orgState === 'ok' ? squareApi({ token: ENV.token, environment: ENV.environment, fetchFn: fetch }) : null;

    // The business's switch (organisations.square_on, migration 058).
    const switchOn = async () => {
      const { data, error } = await admin.from('organisations').select('square_on').eq('id', access.orgId).maybeSingle();
      if (error) return null;
      return !!(data && data.square_on === true);
    };

    // Copies of deleted invoices still in Square: cancelled whenever this
    // business next uses Square. Best effort, a few at a time.
    const sweep = async () => {
      if (!square) return { done: 0 };
      try {
        return await sweepQueued({
          env: ENV, square, limit: 5,
          queue: {
            list: async () => {
              const { data } = await admin.from('square_cancel_queue').select('square_invoice_id').eq('org_id', access.orgId).limit(5);
              return data || [];
            },
            remove: async (id: string) => { await admin.from('square_cancel_queue').delete().eq('square_invoice_id', id).eq('org_id', access.orgId); },
            // A copy left live on an invoice marked paid by hand: the invoice
            // says so now, not only once Square's own notice arrives.
            cancelled: async (id: string) => {
              const now = Date.now();
              await admin.from('invoices').update({ square_status: 'CANCELED', square_public_url: null, square_synced_at: now, updated_at: now })
                .eq('square_invoice_id', id).eq('org_id', access.orgId);
            },
          },
        });
      } catch (_e) { return { done: 0 }; }
    };

    if (action === 'status') {
      // Settings > Square is the owner's.
      if (access.role !== 'admin') return json({ error: 'Only the business owner can see how Square is set up.', code: 'owner-only' }, 403);
      // Another business: nothing at all about this Square account.
      if (orgState === 'other') return json({ ok: true, thisBusiness: false });
      // Nobody is named yet: what is missing, as booleans, and no Square call.
      if (orgState === 'not-set') {
        const tokenSet = Boolean(ENV.token); // yes or no only, never the token
        return json({ ok: true, thisBusiness: null, orgSet: false, tokenSet, webhookKeySet: ENV.webhookKeySet, sandbox: ENV.environment === 'sandbox', locationFound: false, webhookUrl: ENV.webhookUrl });
      }
      const report = await statusReport({ env: ENV, square });
      const on = await switchOn();
      await sweep();
      return json({ ok: true, thisBusiness: true, orgSet: true, ...report, switchOn: on === true, databaseReady: on !== null });
    }

    if (orgState === 'other') return json({ error: WORDS.notThisBusiness, code: 'other-business', setup: true }, 403);
    if (orgState !== 'ok' || !ENV.token || !square) return json({ error: WORDS.notSetUp, code: 'not-set-up', setup: true }, 503);

    if (action === 'sweep') return json({ ok: true, ...(await sweep()) });

    if (action !== 'push' && action !== 'cancel' && action !== 'refresh-link') return json({ error: 'Unknown action' }, 400);
    const invoiceId = cleanId(body.invoiceId);
    if (!invoiceId) return json({ error: 'invoiceId is required' }, 400);

    // Read as the caller: the database's own rules decide whether they may.
    const { data: row, error: readError } = await userClient.from('invoices').select('*').eq('id', invoiceId).maybeSingle();
    if (readError) {
      if (missingColumns(readError)) return json({ error: WORDS.needsUpdate, code: 'needs-update', setup: true }, 503);
      return json({ error: 'Could not read that invoice. Try again shortly.', retry: true }, 502);
    }
    if (row && !('square_invoice_id' in row)) return json({ error: WORDS.needsUpdate, code: 'needs-update', setup: true }, 503);
    const invoice = row && row.org_id === access.orgId ? row : null;

    const store = {
      save: async (patch: Record<string, unknown>) => {
        const { error } = await admin.from('invoices').update(patch).eq('id', invoiceId).eq('org_id', access.orgId);
        if (error) throw new Error('Could not write Square\'s answer on the invoice: ' + error.message);
      },
      getCustomer: async (key: string) => {
        const { data } = await admin.from('square_customers').select('square_customer_id').eq('org_id', access.orgId).eq('contact_key', key).maybeSingle();
        return (data && data.square_customer_id) || '';
      },
      saveCustomer: async (key: string, id: string) => {
        await admin.from('square_customers').upsert({ org_id: access.orgId, contact_key: key, square_customer_id: id, updated_at: new Date().toISOString() });
      },
    };

    let result;
    if (action === 'push') {
      let job = null;
      if (invoice && invoice.job_id) {
        const { data } = await userClient.from('jobs').select('client_phone, client_id').eq('id', invoice.job_id).maybeSingle();
        job = data || null;
      }
      const on = await switchOn();
      if (on === null) return json({ error: WORDS.needsUpdate, code: 'needs-update', setup: true }, 503);
      result = await pushCopy({ env: ENV, invoice, job, switchOn: on, issuing: body.issuing === true, square, store, nowMs: Date.now() });
      await sweep();
    } else if (action === 'cancel') {
      result = await cancelCopy({ env: ENV, invoice, square, store, nowMs: Date.now() });
    } else {
      result = await refreshLink({ env: ENV, invoice, square, store, nowMs: Date.now() });
    }
    return json(result.body, result.status);
  } catch (err) {
    // Never the request, never a secret: only that it failed.
    console.error('[square-invoice] failed:', err instanceof Error ? err.message : 'unknown error');
    return json({ error: 'Something went wrong copying to Square. Try again shortly.', retry: true }, 500);
  }
});
