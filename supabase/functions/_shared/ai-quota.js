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
