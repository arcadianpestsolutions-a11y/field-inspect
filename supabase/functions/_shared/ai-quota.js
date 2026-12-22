// The AI allowance, asked before every AI call (migration 055, v203).
//
// Each call costs real money and nothing limited how many one login could
// make: a stolen password, or a screen stuck in a loop, could have run up a
// bill overnight. public.take_ai_call() counts the CALLER only (auth.uid()
// inside the database), records the call, and says whether it may go ahead:
// 120 an hour and 500 a day for one person, 2000 a day for a business. A
// normal inspection walk is about 50.
//
// `client` must be the caller's own client (their Authorization header), so
// the database knows who is asking. Returns '' to go ahead, or one plain
// sentence to show instead.
//
// A failed check is treated as "not now", the same rule the client portal's
// chat uses: a cap that waves everything through whenever the database
// hiccups is not a cap.

export function limitText(reason, limit) {
  if (reason === 'hour') {
    return `The AI has done ${limit} checks for you in the last hour, the most it does in an hour. It is ready again within the hour, and everything else works as normal.`;
  }
  if (reason === 'day') {
    return `You have used the AI's daily allowance (${limit} checks in 24 hours). It is ready again tomorrow, and everything else works as normal.`;
  }
  if (reason === 'business') {
    return `Your business has used the AI's daily allowance (${limit} checks in 24 hours across everyone). It is ready again tomorrow, and everything else works as normal.`;
  }
  if (reason === 'signed-out') return 'Sign in again to use the AI.';
  return 'The AI could not check its allowance just now. Try again in a minute.';
}

export async function takeAiCall(client, fn, action) {
  try {
    const { data, error } = await client.rpc('take_ai_call', {
      p_fn: String(fn || '').slice(0, 40),
      p_action: String(action || '').slice(0, 40),
    });
    if (error) {
      console.error('[ai-quota]', error.message);
      return limitText('');
    }
    if (data && data.allowed === true) return '';
    return limitText(data && data.reason, data && data.limit);
  } catch (e) {
    console.error('[ai-quota]', e instanceof Error ? e.message : String(e));
    return limitText('');
  }
}

// v245 (audit OPS-8): the allowance counts calls, so one call must not carry
// any number of photos or any length of recording. Checked BEFORE the
// allowance is asked, so a refused call costs nothing and is not counted.
// The app sends no more than these (ai.js), so a normal tap never meets them.
export const AI_IMAGE_LIMITS = {
  'draft-report': 24,
  'identify-pest': 6,
  'identify-tree': 6,
  'trace-building': 6,
  'sort-photos': 40,
  'check-shot': 1,
};
export const AI_AUDIO_MAX_BYTES = 10 * 1024 * 1024;

// How many pictures a request carries, in each action's own shape.
function imageCount(action, body) {
  const b = body || {};
  const len = (v) => (Array.isArray(v) ? v.length : 0);
  if (action === 'draft-report') return Math.max(len(b.photos), len(b.frames));
  if (action === 'check-shot') return b.image ? 1 : 0;
  if (action === 'trace-building') return Math.max(len(b.images), b.imageBase64 ? 1 : 0);
  return len(b.images);
}

// '' when the request is a size the AI takes, or one plain sentence to show.
export function aiSizeProblem(action, body) {
  const limit = AI_IMAGE_LIMITS[action];
  if (!limit) return '';
  const n = imageCount(action, body);
  if (n > limit) {
    return `That is more photos than the AI reads at once (${n}, and it takes up to ${limit}). Choose fewer and try again.`;
  }
  const audio = body && typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
  // Base64 carries 3 bytes in every 4 characters.
  if (audio && Math.floor((audio.length * 3) / 4) > AI_AUDIO_MAX_BYTES) {
    return 'That recording is too long for the AI (over 10 MB). Record a shorter one and try again.';
  }
  return '';
}

// takeAiCall, plus the id of the row it wrote, so the tokens the call used
// can be put on that row afterwards (recordAiTokens). { refusal, id }.
export async function takeAiCallWithId(client, fn, action) {
  try {
    const { data, error } = await client.rpc('take_ai_call', {
      p_fn: String(fn || '').slice(0, 40),
      p_action: String(action || '').slice(0, 40),
    });
    if (error) {
      console.error('[ai-quota]', error.message);
      return { refusal: limitText(''), id: null };
    }
    if (data && data.allowed === true) {
      const id = Number(data.id);
      return { refusal: '', id: Number.isFinite(id) ? id : null };
    }
    return { refusal: limitText(data && data.reason, data && data.limit), id: null };
  } catch (e) {
    console.error('[ai-quota]', e instanceof Error ? e.message : String(e));
    return { refusal: limitText(''), id: null };
  }
}

// Best effort: a count that does not save never stops the answer reaching
// the person (before migration 084 the function does not exist).
// `client` is the SERVER's client (service role), not the caller's: a
// signed-in login cannot write token counts, so it cannot zero its own
// (084, review R1-2). `userId` is the person the allowance was taken for;
// the count goes only on their row.
export async function recordAiTokens(client, id, userId, usage) {
  if (id == null || !client || !userId) return false;
  try {
    const u = usage || {};
    const { data, error } = await client.rpc('record_ai_tokens', {
      p_id: id,
      p_user: String(userId),
      p_input: Math.max(0, Math.round(Number(u.input) || 0)),
      p_output: Math.max(0, Math.round(Number(u.output) || 0)),
    });
    if (error) { console.warn('[ai-quota] tokens not recorded:', error.message); return false; }
    return data === true;
  } catch (e) {
    console.warn('[ai-quota] tokens not recorded:', e instanceof Error ? e.message : String(e));
    return false;
  }
}
