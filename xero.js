// Client for the `xero` Supabase Edge Function.
//
// This module never holds a Xero token — it can't, safely, in a public PWA
// bundle. It asks the Edge Function to act on Xero, and the function holds
// the credentials. See supabase/functions/xero/index.ts.
//
// The OAuth round trip lands back on this app's own URL carrying ?code=,
// which captureAuthCodeFromUrl() below picks up on load.
(() => {
  'use strict';

  if (!window.supabaseClient) {
    console.warn('[xero] Supabase not configured — Xero integration unavailable.');
    return;
  }
  const supabaseClient = window.supabaseClient;

  async function invoke(body) {
    const { data, error } = await supabaseClient.functions.invoke('xero', { body });
    if (error) {
      // functions.invoke collapses any non-2xx into a generic message, which
      // hides the actual reason ("not connected", "not configured"). Read the
      // real body so the technician gets told what to do about it.
      let detail = '';
      try {
        if (error.context && typeof error.context.json === 'function') {
          const parsed = await error.context.json();
          detail = parsed && parsed.error ? parsed.error : '';
        }
      } catch (e) { /* fall through to the generic message */ }
      throw new Error(detail || error.message || 'Xero request failed');
    }
    if (data && data.error) throw new Error(data.error);
    return data;
  }

  const status = () => invoke({ action: 'status' });
  const exchangeCode = (code, state) => invoke({ action: 'exchange-code', code, state });
  const disconnect = () => invoke({ action: 'disconnect' });
  const createInvoice = (invoice) => invoke({ action: 'create-invoice', invoice });

  // Xero redirects back to this app with ?code=...&state=... after the user
  // grants access. Strip those params out of the address bar once captured so
  // a refresh doesn't try to redeem an already-used code.
  async function captureAuthCodeFromUrl() {
    const params = new URLSearchParams(location.search);
    const code = params.get('code');
    if (!code) return null;
    // Sent back to the server, which checks it is the one it handed out (v154).
    const state = params.get('state') || '';

    params.delete('code');
    params.delete('state');
    params.delete('session_state');
    const clean = location.pathname + (params.toString() ? '?' + params : '');
    history.replaceState({}, '', clean);

    try {
      const result = await exchangeCode(code, state);
      return { ok: true, tenantName: result.tenantName };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  const invoiceStatuses = (ids) => invoke({ action: 'invoice-statuses', ids });

  // Asks Xero where every invoice this phone sent is up to, and writes down
  // what changed (v121). Until now Scope only ever knew the status at the
  // moment of sending, always DRAFT, so it never learned anything was paid.
  // Only invoices that can still change are asked about. Returns how many
  // changed, or { notConnected: true } quietly when Xero is not set up.
  async function refreshStatuses() {
    const settled = new Set(['PAID', 'VOIDED', 'DELETED']);
    const open = (await DB.getAllInvoices())
      .filter((i) => i.xeroInvoiceId && !settled.has(String(i.xeroStatus || '').toUpperCase()));
    if (!open.length) return { changed: 0, asked: 0 };
    let changed = 0;
    for (let k = 0; k < open.length; k += 50) {
      const batch = open.slice(k, k + 50);
      let result;
      try {
        result = await invoiceStatuses(batch.map((i) => i.xeroInvoiceId));
      } catch (e) {
        if (/not connected|not configured/i.test(String(e && e.message))) return { changed, notConnected: true };
        throw e;
      }
      const byId = new Map((result.invoices || []).map((r) => [r.xeroInvoiceId, r]));
      for (const inv of batch) {
        const r = byId.get(inv.xeroInvoiceId);
        if (!r || !r.xeroStatus || r.xeroStatus === inv.xeroStatus) continue;
        // The stored copy as it is now, not as it was read before asking
        // Xero (v211): anything saved during the wait, paid included, stays.
        const latest = (await DB.getInvoice(inv.id).catch(() => null)) || inv;
        const next = { ...latest, xeroStatus: r.xeroStatus };
        if (String(r.xeroStatus).toUpperCase() === 'PAID' && !next.paidAt) next.paidAt = r.fullyPaidAt || Date.now();
        await DB.saveInvoice(next);
        changed += 1;
        // v237 review (R2-3): a payment Xero tells this device about is
        // news for "What's new" (whats-new.js decides; it sends nothing).
        if (next.paidAt && !latest.paidAt) {
          try { if (window.WhatsNew && typeof window.WhatsNew.pulled === 'function') window.WhatsNew.pulled('invoices', latest, next, { via: 'xero' }); } catch (e) { /* not news, then */ }
        }
      }
    }
    return { changed, asked: open.length };
  }

  window.Xero = { status, exchangeCode, disconnect, createInvoice, invoiceStatuses, refreshStatuses, captureAuthCodeFromUrl };
})();
