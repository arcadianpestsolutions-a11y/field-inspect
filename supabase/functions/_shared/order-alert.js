// ---------------------------------------------------------------------------
// order-alert.js - telling the office a client has ordered online (v246,
// audit OPS-7). Shared by the client-portal Edge Function and the browser
// test suite. Pure: no imports, no network.
//
// WHY       An agent orders an inspection from their client page on a Friday
//           evening for Saturday morning. Before this nobody knew until
//           someone opened Scope, by which time the slot was gone or the
//           agent had rung someone else.
//
// WHAT      One short email to the business's OWN office address (the one
//           set for office copies, else the business email), never to a
//           client, from the business itself (its name on the From line).
//           It says an order is waiting and how many are waiting in all.
//           Nothing about who ordered, where or what: the office opens Scope
//           for that, behind its login.
//
// WHEN      Only for a NEW order (not a retry of one already taken), only
//           while the owner's switch is on (Settings > Business details,
//           organisations.order_alerts_on, on for every business), never in
//           the business's test mode unless the office address is on its
//           test list, at most one every 5 minutes per business (a burst of
//           orders is one email; the count says how many), and inside the
//           business's daily sending limit (send-log.js). Every one is in
//           the send log.
// ---------------------------------------------------------------------------

export const GAP_MINUTES = 5;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (v) => (v == null ? '' : String(v)).trim();

// Whether to send, and to whom. `biz` is what business.js loadBusiness
// gives; `tests` what allow-list.js testListsFor gives for it; `configured`
// whether the mail service is set up. { send: true, to } or { send: false,
// reason }.
export function orderAlertPlan({ biz, tests, configured } = {}) {
  const b = biz || {};
  if (!configured) return { send: false, reason: 'not-set-up' };
  if (b.readOk !== true) return { send: false, reason: 'business-unread' };
  if (b.orderAlertsOn === false) return { send: false, reason: 'switched-off' };
  const to = clean(b.officeEmail).toLowerCase();
  if (!to || !EMAIL.test(to)) return { send: false, reason: 'no-office-address' };
  const list = tests && tests.email;
  if (list && !list.has(to)) return { send: false, reason: 'not-on-test-list' };
  return { send: true, to };
}

// The words. `waiting`: how many orders are waiting in all (this one
// included), or null when that could not be counted.
export function orderAlertWords(waiting) {
  const n = Number.isInteger(waiting) && waiting > 0 ? waiting : null;
  const more = n && n > 1 ? ` ${n} orders are waiting in all.` : '';
  const line = `A new order is waiting in Scope.${more} Open Scope to book it or decline it.`;
  const why = 'You get this email because new-order alerts are on in Settings > Business details.';
  return {
    subject: n && n > 1 ? `${n} orders waiting in Scope` : 'New order waiting in Scope',
    text: `${line}\n\n${why}`,
    html: `<p>${line}</p><p style="font-size:12px;color:#6b767e">${why}</p>`,
  };
}
