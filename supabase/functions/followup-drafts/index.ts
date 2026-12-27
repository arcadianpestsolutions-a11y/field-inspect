// Follow-up drafts (v231): writes the words for a day's follow-ups, for a
// person to read, change and send themselves.
//
// WHY       Tal, 15 Dec 2026, step 2 of his list ("AI follow-up drafts"); his
//           to-do item 1.3: "AI-written follow-up drafts each night (quiet
//           quotes, due inspections, unpaid invoices), a person approves
//           every one".
//
// NOTHING IS SENT. This function only returns words. It never reads or
//           writes a client, a job, a quote or an invoice, never sends a text
//           or an email, and nothing it returns goes into a report. The app
//           shows each draft; a person opens it in their own Messages or
//           email app and presses send there.
//
// PRIVACY   The AI is given NO names, addresses, phone numbers, emails,
//           amounts, quote or invoice numbers, notes or any other text from
//           Scope's records. For each item it gets only: the kind of
//           follow-up, the kind of visit (from a fixed list), overdue or
//           coming up, whole numbers of days or months, whether there is a
//           link; and the tone. cleanRequest() (_shared/followup-drafts.js)
//           rebuilds every item from those fields alone, so even an app that
//           sent more could not pass it on. The AI writes placeholders
//           ({first_name}, {address}, {link} ...) that the app fills in on
//           the phone. The AI provider (Anthropic) is already named in the
//           privacy policy; nothing new is shared, so the wording there need
//           not change.
//           This function never logs the request or the AI's answer: only
//           status codes and error messages from the AI service.
//           Nothing here is kept for teaching Scope's AI, so the owner's
//           "Help improve Scope's AI" switch (migration 071) has nothing to
//           decide here: drafts are written whether it is on or off.
//
// WHO       A signed-in person of a business (mayUse 'business'), as the
//           booking assistant (schedule-agent). Follow-ups is open to every
//           person of a business today (owner and technicians alike; there
//           is no permission switch for it), so the same people may ask for
//           drafts. A subcontractor or an unapproved login is refused.
//
// ALLOWANCE One request is one batch of up to 25 items (asked in parts, see
//           FAILING) and counts as ONE AI call against the person's allowance (take_ai_call, migration
//           055: 120 an hour, 500 a day, 2000 a day for a business). The app
//           asks once a day per person, plus each "Write fresh drafts" tap.
//
// FAILING   The items go to the AI in small parts (CHUNK, 5 items) asked
//           side by side, each with little thinking and a short answer, so a
//           full batch of 25 comes back in well under a minute (v231 review
//           R1-1: one call for 25 items ran past its 20 second limit and lost
//           them all). Each part has AI_TIMEOUT_MS. A part that is slow,
//           fails, is cut off (stop_reason max_tokens) or is not the JSON
//           asked for loses only its own items, and of a cut-off answer every
//           draft that came back whole is kept (parseModelText). Only when no
//           part gives anything does it return { drafts: {}, aiFailed: true }
//           with status 200: the app then uses Scope's standard wording for
//           every item, so the screen never breaks, and tries again later.
//           A draft that fails the checks (validateDraft) is left out, and
//           the app uses the standard wording for that one.
//
// WHEN      There is no server timer yet: the app asks the first time
//           someone opens Follow-ups each day. A true nightly run (drafts
//           ready before anyone opens the app) needs Tal to switch on the
//           pg_cron extension in Supabase (Database > Extensions), then a
//           scheduled job that calls a variant of this function per business
//           with the same privacy-stripped items. NOT built: it would need
//           the server to work out who is due, which today only the app does.
//
// Requires ANTHROPIC_API_KEY (already set for analyze-inspection).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { ACCESS_REFUSAL, callerAccess, mayUse } from '../_shared/access.js';
import { takeAiCall } from '../_shared/ai-quota.js';
import { CHUNK, buildPrompt, cleanRequest, parseModelText, validateOutput } from '../_shared/followup-drafts.js';

const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY') || '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';

// The same model as the booking assistant and the inspection drafts.
const AI_MODEL = 'claude-opus-5-6';
// Each part of a batch (CHUNK items) is asked side by side; the app waits
// longer than this (followup-drafts.js TIMEOUT_MS).
const AI_TIMEOUT_MS = 40000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

// The model's answer as text, or '' (a failure of any kind).
async function askModel(system: string, user: string): Promise<string> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: abort.signal,
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: AI_MODEL,
        // Five short drafts need about 1,500 words of output. This model
        // always thinks first, which counts towards the limit too: low
        // effort keeps that short, and the limit leaves room for both.
        max_tokens: 10000,
        output_config: { effort: 'low' },
        fallbacks: 'default',
        system,
        messages: [{ role: 'user', content: user }],
      }),
    });
    if (!res.ok) {
      // The status only: the body can echo the request.
      console.error('[followup-drafts] AI service answered', res.status);
      return '';
    }
    const data = await res.json();
    if (data && data.stop_reason === 'refusal') {
      console.error('[followup-drafts] AI declined');
      return '';
    }
    // Cut off at max_tokens: what came back is still read, and every draft
    // in it that is whole is kept (parseModelText).
    if (data && data.stop_reason === 'max_tokens') console.error('[followup-drafts] AI answer cut off');
    const blocks = Array.isArray(data && data.content) ? data.content : [];
    return blocks.filter((b: { type?: string }) => b && b.type === 'text').map((b: { text?: string }) => String(b.text || '')).join('\n');
  } catch (e) {
    console.error('[followup-drafts] AI call failed:', e instanceof Error ? e.name : 'error');
    return '';
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    if (!ANTHROPIC_API_KEY || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
      console.error('[followup-drafts] a secret is missing');
      return json({ error: 'Drafts are not set up on the server yet.' }, 500);
    }
    const authHeader = req.headers.get('Authorization') || '';
    const supabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser();
    if (authError || !user) return json({ error: 'Not authenticated' }, 401);
    const access = await callerAccess(supabaseClient);
    if (!access) return json({ error: ACCESS_REFUSAL.unknown }, 503);
    if (!mayUse(access, 'business')) return json({ error: ACCESS_REFUSAL.business }, 403);

    let body: unknown = null;
    try { body = await req.json(); } catch (_e) { body = null; }
    // Everything but the allowed fields is dropped here.
    const request = cleanRequest(body);
    if (!request.items.length) return json({ drafts: {} });

    // One batch, one call (see ALLOWANCE above).
    const refusal = await takeAiCall(supabaseClient, 'followup-drafts', 'batch');
    if (refusal) return json({ error: refusal, limited: true }, 429);

    // In parts of CHUNK items, asked side by side (see FAILING above).
    const parts: { tone: string; items: unknown[] }[] = [];
    for (let i = 0; i < request.items.length; i += CHUNK) parts.push({ tone: request.tone, items: request.items.slice(i, i + CHUNK) });
    const answers = await Promise.all(parts.map(async (part) => {
      const prompt = buildPrompt(part);
      const text = await askModel(prompt.system, prompt.user);
      const parsed = text ? parseModelText(text) : null;
      return parsed ? validateOutput(parsed, prompt.items) : null;
    }));
    if (answers.every((a) => !a)) return json({ drafts: {}, aiFailed: true });
    const drafts = Object.assign({}, ...answers.filter(Boolean));
    return json({ drafts, model: AI_MODEL });
  } catch (err) {
    console.error('[followup-drafts]', err instanceof Error ? err.message : 'error');
    return json({ drafts: {}, aiFailed: true });
  }
});
