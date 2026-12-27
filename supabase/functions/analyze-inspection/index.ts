// Edge Function backing the AI-assisted inspection features:
//   - 'draft-report': reads the zone-labelled photographs from an inspection
//     (or, for older jobs and imported footage, sampled video frames plus
//     narration) and returns draft values for aiFillable report fields.
//   - 'trace-building': reads a building's exterior perimeter out of aerial
//     photography, returning a polygon that seeds the mud-map sketch.
//   - 'identify-pest': names the insect in a photo and rates confidence, so a
//     technician is not identifying from memory at the tailgate.
//   - 'identify-tree': names the tree and reports its termite susceptibility,
//     which is what decides whether it is worth drilling.
//   - 'sort-photos': files loose photos into the report section each belongs
//     to, so the general photo bucket does not have to be sorted by hand.
//
// Both API keys (Anthropic, OpenAI) are Edge Function secrets, set via:
//   supabase secrets set ANTHROPIC_API_KEY=... OPENAI_API_KEY=...
// Never exposed to the client. Every request must carry a valid signed-in
// user's auth token (checked below) — this function costs real money per
// call, so it's gated the same way the rest of this app's data is (any
// authenticated technician, matching the existing shared-team RLS model).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { ACCESS_REFUSAL, callerAccess, mayUse } from '../_shared/access.js';
import { aiSizeProblem, recordAiTokens, takeAiCallWithId } from '../_shared/ai-quota.js';

const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY') || '';
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') || '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
// v245 (084, review R1-2): only the server writes what a call used, so a
// signed-in login cannot write 0 onto its own calls first. Supabase sets this
// key for every function; without it the counts are simply not written (the
// AI itself does not need it, so it is not in missingSecrets).
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
let tokenWriter: ReturnType<typeof createClient> | null = null;
function serverClient() {
  if (!SERVICE_ROLE_KEY || !SUPABASE_URL) return null;
  if (!tokenWriter) tokenWriter = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  return tokenWriter;
}

// Same reasoning as the other functions: a non-null assertion checks nothing
// at runtime, so an unset secret used to fail wherever it was first touched
// rather than where it could be explained. OPENAI_API_KEY is left out of the
// required set on purpose — it is only used for audio transcription, and a
// photo-only draft works perfectly well without it.
function missingSecrets(): string[] {
  return Object.entries({ ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_ANON_KEY })
    .filter(([, v]) => !v).map(([k]) => k);
}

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

interface TranscriptSegment { start: number; end: number; text: string }
interface Transcription { text: string; segments: TranscriptSegment[] }

async function transcribeAudio(audioBase64: string, mimeType: string): Promise<Transcription> {
  const audioBytes = Uint8Array.from(atob(audioBase64), (c) => c.charCodeAt(0));
  const ext = mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([audioBytes], { type: mimeType }), `audio.${ext}`);
  form.append('model', 'whisper-1');
  form.append('response_format', 'verbose_json');

  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Whisper transcription failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return {
    text: data.text || '',
    segments: (data.segments || []).map((s: any) => ({ start: s.start, end: s.end, text: s.text })),
  };
}

// WHICH MODEL, AND WHICH PROMPT (v123).
// One place for the model, and a version for each prompt, so every answer the
// app keeps can say exactly what produced it. That matters twice over: the
// accuracy tally is only meaningful per model and prompt (a change to either
// is a new thing being measured), and a report that relied on a suggestion
// can show, years later, which version suggested it.
//
// CHANGE THE DATE in PROMPT_VERSIONS whenever that action's prompt text
// changes, and treat a model change the same way. Do not switch models
// without measuring the new one against the graded photo set first: a newer
// model is not automatically better at reading termite damage from a phone
// photo, and the trial in ai-trial/ is the only evidence there is.
const AI_MODEL = 'claude-opus-5-6';
// How hard the model thinks, per action (v260). This model always thinks, and
// effort is the only control over how much. The two quick jobs a technician
// stands and waits for are 'low'; reading evidence is 'medium'.
const EFFORT: Record<string, 'low' | 'medium' | 'high'> = { 'check-shot': 'low', 'sort-photos': 'low' };
// A request the safety checks decline is asked again of the model Anthropic
// recommends for it, on their side, in the same call.
const AI_BETAS = 'server-side-fallback-2026-07-01';
const PROMPT_VERSIONS: Record<string, string> = {
  'draft-report': 'draft-report@2026-12-27',
  'identify-pest': 'identify-pest@2026-12-27',
  'identify-tree': 'identify-tree@2026-12-27',
  'sort-photos': 'sort-photos@2026-12-27',
  'trace-building': 'trace-building@2026-12-27',
  'check-shot': 'check-shot@2026-12-27',
};

// What the app records next to an answer. `model` is what the API says served
// the request (data.model), which is the truth even if AI_MODEL is an alias.
// What one call cost (v142), so a report can say what its AI cost. US dollars
// per million tokens, Anthropic's list price for the model in AI_MODEL. A
// model not in this table is reported with tokens but no cost, rather than a
// guessed one.
const PRICE_PER_MTOK: Record<string, { input: number; output: number }> = {
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
};

function aiStamp(action: string, servedModel: string, usage?: { input: number; output: number }) {
  const model = servedModel || AI_MODEL;
  const price = PRICE_PER_MTOK[model] || PRICE_PER_MTOK[AI_MODEL];
  const u = usage || { input: 0, output: 0 };
  // Hundredths of a US cent, as a whole number: a single photo costs a cent or two.
  const costCentsX100 = price ? Math.round(((u.input * price.input + u.output * price.output) / 1e6) * 100 * 100) : null;
  return {
    action, model, requestedModel: AI_MODEL, promptVersion: PROMPT_VERSIONS[action] || `${action}@unversioned`,
    inputTokens: u.input, outputTokens: u.output, costUsdCentsX100: costCentsX100,
  };
}

async function callClaude(action: string, systemPrompt: string, userContent: unknown[]): Promise<{ text: string; stop: string; model: string; usage: { input: number; output: number } }> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': AI_BETAS,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: AI_MODEL,
      // Thinking counts towards this too, so it is well above the answer's size.
      max_tokens: 16000,
      output_config: { effort: EFFORT[action] || 'medium' },
      fallbacks: 'default',
      system: systemPrompt,
      messages: [{ role: 'user', content: userContent }],
    }),
  });
  if (!res.ok) throw new Error(`Claude API call failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  const u = data.usage || {};
  const usage = { input: Number(u.input_tokens) || 0, output: Number(u.output_tokens) || 0 };
  // Every text block, joined: a fallback can leave more than one.
  const text = (data.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  return { text, stop: String(data.stop_reason || ''), model: typeof data.model === 'string' ? data.model : '', usage };
}

// Claude may wrap JSON in a code fence despite instructions not to — strip it defensively.
function extractJson(text: string): any {
  const match = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const raw = match ? match[1] : text;
  return JSON.parse(raw);
}

// One model call whose answer must be JSON, retried once if it is not. About
// one reply in 190 in the October 2026 photo trial came back as broken JSON
// (an unclosed string mid-answer); asking again almost always fixes it, and a
// technician staring at "AI failed" for a one-off glitch is the worse outcome.
// The tokens of every call this request makes, put on its ai_calls row at the
// end (v245, audit OPS-8), whether or not the answer could be used.
type Meter = { input: number; output: number };

async function callClaudeJson(action: string, systemPrompt: string, userContent: unknown[], meter?: Meter): Promise<{ parsed: any; model: string; usage: { input: number; output: number } }> {
  let lastError: unknown = null;
  // A retried call costs both attempts, so both are counted.
  const usage = { input: 0, output: 0 };
  for (let attempt = 0; attempt < 2; attempt++) {
    const { text, stop, model, usage: u } = await callClaude(action, systemPrompt, userContent);
    usage.input += u.input;
    usage.output += u.output;
    if (meter) { meter.input += u.input; meter.output += u.output; }
    // Asking again would end the same way, and cost the same again.
    if (stop === 'refusal') throw new Error('The AI declined to read these photos. Fill this part in yourself.');
    if (stop === 'max_tokens') throw new Error('The AI ran out of room before it finished. Try again with fewer photos.');
    try {
      return { parsed: extractJson(text), model, usage };
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      lastError = err;
      console.warn('[analyze-inspection] reply was not valid JSON, retrying once:', (err as Error).message);
    }
  }
  throw lastError;
}

async function handleDraftReport(body: any, meter: Meter) {
  const { frames, photos, audioBase64, audioMimeType, fieldSchema, reportType } = body;
  // `photos` is the current shape: zone-labelled photographs from a
  // walkthrough. `frames` is the older one — video stills, still produced by
  // Import Footage and by jobs recorded before inspections became photo-only.
  const usingPhotos = Array.isArray(photos) && photos.length > 0;
  if (!usingPhotos && !Array.isArray(frames)) {
    return json({ error: 'draft-report requires photos[] or frames[]' }, 400);
  }
  if (!fieldSchema) return json({ error: 'draft-report requires fieldSchema' }, 400);

  const isPestTreatment = reportType === 'pest_treatment';

  const transcription = audioBase64
    ? await transcribeAudio(audioBase64, audioMimeType || 'audio/webm')
    : { text: '', segments: [] };

  function imageBlock(dataUrl: string) {
    const match = String(dataUrl || '').match(/^data:(image\/\w+);base64,(.+)$/);
    return {
      type: 'image',
      source: { type: 'base64', media_type: match ? match[1] : 'image/jpeg', data: match ? match[2] : '' },
    };
  }

  const domainDescription = isPestTreatment
    ? 'a general pest treatment / chemical application report (residential, commercial, or industrial pest control, Australia)'
    : 'a termite inspection report (AS 3660.2-2017; AS 4349.3 for a pre-purchase inspection; Australia)';
  const zoneExamples = isPestTreatment
    ? '(e.g. "Kitchen", "Roof Void", "Exterior Perimeter")'
    : '(e.g. "Kitchen", "Subfloor", "Roof Void")';

  // Photographs are deliberate and zone-labelled, so they support a much more
  // thorough reading than sampled video frames did. The instruction that
  // matters most is the second block: previously the model effectively used
  // photos to answer the obstruction fields and little else, so a clear shot
  // of a subfloor bearer — which speaks to moisture, ventilation, ant capping
  // and workings all at once — went mostly unused.
  const sourceDescription = usingPhotos
    ? `You are given ${photos.length} photograph${photos.length === 1 ? '' : 's'} the technician deliberately took during the inspection. Each is labelled with the zone they were standing in and the order it was taken. These are considered photographs of things the technician chose to record, not incidental frames — treat every one as evidence that was worth capturing, and work out why each was taken.`
    : 'You are given still frames sampled from the technician\'s walkthrough video, and a transcript of any spoken narration.';

  const systemPrompt = `You are assisting a licensed pest technician drafting ${domainDescription}.

${sourceDescription}

Reading each photo against the whole question set.
A single image usually answers several questions at once. A subfloor photograph can show mudding (workings), damp staining (high moisture), blocked vents (ventilation), the state of ant capping, and stored goods against a wall (an obstruction) — all at the same time. Work through the field list below and, for each field, ask whether anything in any of the photographs bears on it. Do not stop at the first field a photo seems to be "for".

This applies especially to the yes/no findings. If the photographs show clear evidence relevant to a yes/no question, answer it. If they show the area plainly with no sign of the thing being asked about, that is also evidence and "No" may well be the right answer — say so. Only leave a field out when the photographs genuinely do not bear on it.

Telling the causes of damaged timber apart.
Hollowed, galleried, flaking or crumbling timber is consistent with several different things that are routinely mistaken for one another:
  - Termite workings — galleries running with the grain, packed with mud or soil, surface blistering, and often an intact paint or veneer skin left over the damage.
  - Wood-boring beetles — small round or oval exit holes, roughly 1-3 mm, with fine powdery frass; damage concentrated in the sapwood.
  - Fungal decay (wet rot, brown rot, dry rot) — timber cracked into cubes or splitting both along and across the grain, soft, crumbling or discoloured, with no galleries, no mud and no exit holes, usually somewhere water has been sitting.
Before answering any damage question, work out which of these the photograph actually distinguishes, and name the deciding feature in your reason. If the visible evidence does not separate them — and a single photograph of degraded timber very often does not — do not answer the termite questions from it. Leave them out and say why. Calling fungal decay termite damage is the most expensive mistake available here, and "consistent with termite workings" is not a finding when rot would look the same.

Beetle damage is under-reported for the opposite reason: exit holes and frass are small and easy to pass over while looking for termite evidence. If a photograph shows them, answer the borer questions on it.

What is mistaken for termite mud. In real inspection photos these have been read as termite workings when they were not:
  - Rust scale and flaking on metal ant capping — it is the capping corroding, which belongs in antCappingCondition, not in the termite fields.
  - Mortar squeezed out of brick joints, mortar droppings on sleeper walls, cement render and patching on piers.
  - Mould, efflorescence, blistered or flaking paint on interior walls and ceilings — that is moisture and ventilation, not termites.
  - Leaf litter, soil splash and organic debris against cladding or along a path.
  - The rough concrete face of a slab edge behind a garden bed or pebbles.
Termite mud has its own look: a lead or tube of fairly even width that runs continuously from soil or masonry onto timber or across a barrier, or soil packed into timber along the grain. Answer workingsFound "Yes" only when you can name that feature; otherwise describe what you see and let the technician decide.

Trees, stumps, fence posts and landscaping timbers are termite evidence too.
A hollowed, gutted or tunnelled tree trunk, stump, fallen branch, fence post or garden-edge timber is very often termite damage in this region, and it is what these inspections record most. Do not file it only as tree notes or decay: record it under termite workings with workingsAreas "Trees" or "Landscaping Timbers", say plainly that it is possible termite damage, and recommend probing to confirm. Fungal decay remains the alternative to name when the timber is soft and crumbling with no tunnelling.
This applies only to trees, stumps and garden timbers. On building timber (joists, bearers, fence palings, fascias, cladding, decking) "possible" is never enough: soft, broken or crumbling timber with no tunnelling and no mud is fungal decay — answer fungalDecayFound and leave the termite questions out.

Ventilation and moisture are often what a photo is for.
Mould on walls or ceilings, damp staining, condensation, a subfloor with few or blocked vents, or vents buried by soil or garden beds mean ventilation is Inadequate — answer it. Pooling water, downpipes discharging at the wall, and no stormwater drainage mean site drainage is Inadequate.

Slab edges.
If the edge of a concrete slab is covered by soil, garden beds, mulch, pebbles, paving or render so the inspection zone is not exposed, answer slabEdgeComplies "No" and say what is covering it.

Limits.
Do not state specifics the images cannot support: termite species, product names, measured moisture percentages, timber types you cannot see, or the condition of an area that was not photographed. Absence of a photo is not evidence of absence — if no one photographed the roof void, say nothing about the roof void. Prefer leaving a field out to guessing at it. This is a draft a licensed professional reviews, edits and confirms before it becomes a compliance document; a wrong confident answer costs them more time than a blank.

Fields you may fill (id, section, label, type, options if applicable):
${JSON.stringify(fieldSchema, null, 2)}

For each field you fill, give a one-line reason naming which photo or photos support it, so the technician can check your reading rather than take it on trust.

Also summarise what each zone showed ${zoneExamples}.

Respond with ONLY a JSON object, no other text, no markdown fences, in exactly this shape:
{
  "draftFields": { "<sectionId>": { "<fieldId>": "<value>" } },
  "fieldReasons": { "<sectionId>": { "<fieldId>": "photo 3 (Subfloor) shows ..." } },
  "frameNotes": [ { "zone": "Subfloor", "notes": "...", "photoNumbers": [3, 4] } ]
}`;

  const userContent: unknown[] = [];

  if (usingPhotos) {
    for (const photo of photos) {
      const zone = photo.zone ? String(photo.zone) : 'zone not recorded';
      userContent.push({ type: 'text', text: `Photo ${photo.sequence} — ${zone}` });
      userContent.push(imageBlock(photo.dataUrl));
    }
    userContent.push({
      type: 'text',
      text: 'Work through the field list and fill every field these photographs genuinely bear on.',
    });
  } else {
    userContent.push({
      type: 'text',
      text: `Narration transcript:\n${transcription.text || '(no narration captured)'}`,
    });
    for (const frame of frames.slice(0, 12)) userContent.push(imageBlock(frame.dataUrl));
  }

  const { parsed, model: servedModel, usage } = await callClaudeJson('draft-report', systemPrompt, userContent, meter);

  return json({
    transcript: transcription.text,
    draftFields: parsed.draftFields || {},
    fieldReasons: parsed.fieldReasons || {},
    frameNotes: parsed.frameNotes || [],
    ai: aiStamp('draft-report', servedModel, usage),
  });
}

// 'identify-pest': reads one or more close-up photographs of a pest or
// insect and identifies it — common name, scientific name where the photo
// supports it, confidence, and which of the technician's own picklist
// categories it best matches. This is a narrower, harder question than
// 'draft-report' asks anywhere (species-level identification, not "does
// this photo bear on this yes/no field"), so it gets its own focused prompt
// rather than being folded into the general drafting pass.
//
// Same rule as everything else here: this is a suggestion a licensed
// technician reviews and applies deliberately (see identify-pest-btn in
// report.js) — it is never written into the report on its own.
async function handleIdentifyPest(body: any, meter: Meter) {
  const images = Array.isArray(body.images) ? body.images : [];
  if (!images.length) return json({ error: 'identify-pest requires images[]' }, 400);

  const targetPestOptions: string[] = Array.isArray(body.targetPestOptions) ? body.targetPestOptions : [];

  const systemPrompt = `You are helping a licensed Australian pest control technician identify a pest or insect from a close-up inspection photograph.

You are given ${images.length === 1 ? 'one photograph' : `${images.length} photographs`} taken during a pest inspection or treatment job. Identify every distinct pest or insect you can actually see — most photos show just one, but identify each separately if more than one is visible.

For each one give:
- "commonName": the common name (e.g. "German Cockroach"). Use the most specific name the photo actually supports — if you can only tell it's "a cockroach" and not the species, say that plainly rather than guessing a species.
- "scientificName": the binomial name, only if the photo shows enough detail to support that specific a call. Empty string if not.
- "confidence": "high", "medium", or "low" — be honest. A blurry, distant, or partially-obscured shot is low confidence no matter how common the pest looks.
- "reasoning": one sentence naming the specific visible features that led to this identification (body shape, colouring, size relative to a visible reference, wing pattern, antennae, etc.) — the technician needs to be able to check your reading, not just trust it.
${targetPestOptions.length ? `- "matchedCategory": whichever of these categories this identification best fits — choose the single closest match, exactly as written: ${JSON.stringify(targetPestOptions)}. If genuinely none fit, use "Other".` : ''}

You are identifying an insect, not reading damage. If the photograph shows only damaged, hollowed or rotted timber with no insect in it, return an empty identifications array. Damage is not an identification. Hollowed and galleried timber is caused by termites, by wood-boring beetles and by fungal decay alike, and a photograph of the damage alone does not separate them — answering "termite damage" to one is a guess wearing the clothes of an identification. Mud tubes and shelter tubes are the same trap: ants build them too.

If the photo is too blurry, too distant, or too obscured to identify anything useful, say so in "reasoning" and use "low" confidence rather than inventing a specific answer. If you cannot identify anything at all in the photo(s) — no pest visible — return an empty identifications array rather than guessing at something.

Respond with ONLY a JSON object, no other text, no markdown fences, in exactly this shape:
{
  "identifications": [
    { "commonName": "...", "scientificName": "...", "confidence": "high" | "medium" | "low", "reasoning": "...", "matchedCategory": "..." }
  ]
}`;

  const userContent: unknown[] = [];
  images.forEach((img: any, i: number) => {
    userContent.push({ type: 'text', text: `Photo ${i + 1}` });
    userContent.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType || 'image/jpeg', data: img.base64 },
    });
  });
  userContent.push({ type: 'text', text: 'Identify every distinct pest or insect actually visible in these photographs.' });

  const { parsed, model: servedModel, usage } = await callClaudeJson('identify-pest', systemPrompt, userContent, meter);

  const identifications = (Array.isArray(parsed.identifications) ? parsed.identifications : [])
    .filter((id: any) => id && typeof id.commonName === 'string' && id.commonName)
    .map((id: any) => ({
      commonName: id.commonName,
      scientificName: typeof id.scientificName === 'string' ? id.scientificName : '',
      confidence: ['high', 'medium', 'low'].includes(id.confidence) ? id.confidence : 'low',
      reasoning: typeof id.reasoning === 'string' ? id.reasoning : '',
      matchedCategory: typeof id.matchedCategory === 'string' ? id.matchedCategory : '',
    }));

  return json({ identifications, ai: aiStamp('identify-pest', servedModel, usage) });
}

// 'check-shot' (v147): one photo of one spot on the inspection walk, and one
// question about it: does it look OK, or is there an issue? A suggestion the
// technician confirms with a tap, never an answer in its own right. Kept
// small and cautious on purpose: "unsure" is a good answer, and the lessons
// of the October 2026 photo trial (not everything brown is termite mud; a
// photo cannot prove termites) are restated here because this prompt is
// read on its own.
async function handleCheckShot(body: any, meter: Meter) {
  const img = body.image;
  if (!img || !img.base64) return json({ error: 'check-shot requires image' }, 400);
  const spot = String(body.spot || '').slice(0, 80);
  if (!spot) return json({ error: 'check-shot requires spot' }, 400);
  const hint = String(body.hint || '').slice(0, 300);
  const okMeans = String(body.okLabel || 'OK').slice(0, 40);
  const issueMeans = String(body.issueLabel || 'Issue').slice(0, 40);
  const kinds: { id: string; label: string }[] = (Array.isArray(body.kinds) ? body.kinds : [])
    .filter((k: any) => k && typeof k.id === 'string' && typeof k.label === 'string').slice(0, 8);

  const systemPrompt = `You are assisting a licensed Australian timber pest inspector during a termite inspection (AS 3660.2; AS 4349.3 for a pre-purchase inspection). The inspector has just photographed one spot on the property and must mark it "${okMeans}" or "${issueMeans}". You suggest which; the inspector decides.

The spot: "${spot}".
What the inspector was told to photograph and look for: ${hint || '(no further guidance)'}

Answer about this spot only, from what is actually visible in the photograph.

- "verdict": "ok" if the photo shows the spot and nothing of concern for it; "issue" if the photo shows a problem for this spot; "unsure" if the photo is dark, blurred, too far away, shows something else, or you cannot tell. "unsure" is a good answer: the inspector is standing there and can look again.
- "reason": one short plain sentence naming what you can see that led to the verdict.
- "note": only when the verdict is "issue": one or two plain sentences the inspector could put in the report, saying what is wrong and, where obvious, what should be done. Empty string otherwise.
${kinds.length ? `- "kinds": only when the verdict is "issue": which of these the photo shows, as a list of ids, possibly empty: ${JSON.stringify(kinds)}.` : ''}

What real inspection photos have shown:
- Not everything brown is termite mud. Rust stains, mortar smears, render, dirt splash, mould, spider webbing and ant nests are far more common. Only call termite workings when you can see mud tubes or leads, mud packing in timber, or galleried timber with mud.
- A photograph cannot prove live termites. Only choose a "live termites" kind if insects that are plainly termites are visible in the photo.
- Hollowed, crumbling or cubed timber with no mud is more likely fungal decay than termite damage. Weathered grey timber is not decay by itself.
- A slab edge is an issue when soil, garden beds, paving, render or cladding cover it so the edge of the concrete cannot be seen. A visible band of bare concrete is OK.
- Weep holes are an issue when blocked, buried or bridged. Open gaps in the brickwork just above the slab are OK.
- A hot water relief valve, air conditioner drain, tap or downpipe is an issue when water discharges onto the ground beside the building or the fitting leaks, and OK when piped to a drain or away from the wall.
- Ant capping is an issue when missing, rusted through, damaged or bridged.
- For a meter box: "ok" means a termite treatment durable notice or sticker is visible; "issue" means the photo clearly shows the inside of the box with no such notice; otherwise "unsure".

Respond with ONLY a JSON object, no other text, no markdown fences, in exactly this shape:
{ "verdict": "ok" | "issue" | "unsure", "reason": "...", "note": "..."${kinds.length ? ', "kinds": ["..."]' : ''} }`;

  const userContent: unknown[] = [
    { type: 'image', source: { type: 'base64', media_type: img.mediaType || 'image/jpeg', data: img.base64 } },
    { type: 'text', text: `This is the photo for "${spot}". What do you suggest?` },
  ];
  const { parsed, model: servedModel, usage } = await callClaudeJson('check-shot', systemPrompt, userContent, meter);
  const verdict = ['ok', 'issue', 'unsure'].includes(parsed.verdict) ? parsed.verdict : 'unsure';
  const allowed = new Set(kinds.map((k) => k.id));
  return json({
    verdict,
    reason: typeof parsed.reason === 'string' ? parsed.reason.slice(0, 300) : '',
    note: verdict === 'issue' && typeof parsed.note === 'string' ? parsed.note.slice(0, 300) : '',
    kinds: verdict === 'issue' && Array.isArray(parsed.kinds) ? parsed.kinds.filter((k: any) => allowed.has(k)) : [],
    ai: aiStamp('check-shot', servedModel, usage),
  });
}

// 'identify-tree': reads a photograph of a tree (or stump) near the property
// and identifies its species and termite susceptibility — feeding directly
// into the Conducive Conditions section, since a susceptible or dead tree
// close to the building is exactly the kind of conducive condition that
// section exists to record, and a technician looking at a tree on site has
// no fast way to know which species are actually a termite risk.
async function handleIdentifyTree(body: any, meter: Meter) {
  const images = Array.isArray(body.images) ? body.images : [];
  if (!images.length) return json({ error: 'identify-tree requires images[]' }, 400);

  const systemPrompt = `You are helping a licensed Australian pest/timber pest technician assess a tree or stump photographed near a property, for termite conducive-conditions reporting.

You are given ${images.length === 1 ? 'one photograph' : `${images.length} photographs`} of a tree (or stump) taken during a timber pest inspection.

Which tree. A real inspection photo usually catches neighbouring trees, hedges and garden plants at the edges of frame. List the subject tree first — the one the photograph was actually taken of, normally the largest and most central. Only list a second or third tree if it is genuinely close to the structure and worth reporting; ignore incidental background greenery and ornamental shrubs. A technician reading a list of six plants will not find the one that matters.

For each tree give:
- "isSubject": true for the tree the photo was taken of, false for any additional tree you list.
- "species": the common name, as specific as the photo genuinely supports (e.g. "Sydney Blue Gum (Eucalyptus saligna)" if you can tell, "a fig (Ficus sp.)" or "a eucalypt species" if you can only place the genus, "unable to identify species" if the photo doesn't support even that). Never state species-level certainty the photo can't support. Common in Australian suburban inspections: eucalypts, figs (Ficus), camphor laurel, liquidambar, jacaranda, melaleuca, callistemon, cypress and pines.
- "susceptibility": "high", "moderate", or "low" — the tree's termite susceptibility/risk, based on both:
  (a) known termite susceptibility of the species/genus where confidently identified (e.g. many eucalypts and other susceptible hardwoods carry real risk, especially in heartwood; pines and other resinous conifers are comparatively more resistant but not immune), and
  (b) what the photo actually shows: dead or dying wood, hollow or damaged trunk, visible fungal fruiting bodies (conks/brackets), existing termite mud tubes or galleries, and stumps or deadwood are all high risk regardless of species, because dead timber is exactly what termites use — a species-level "low" risk tree that is visibly dead or hollow is still high risk in this assessment.
- "proximityToStructure": how close the tree is to the building, judged from the photo: "overhanging" (canopy or limbs above the roof), "adjacent" (roughly within 1-3 m of the wall or slab), "nearby" (roughly 3-10 m), "distant" (beyond that), or "not visible in frame" if the building does not appear. This is often the single most decision-relevant fact in the photo — a highly susceptible tree ten metres away matters far less than a moderate one against the slab — so judge it from what is actually shown and say "not visible in frame" rather than guessing.
- "rootRisk": true if this species and size would be expected to lift or crack nearby paving, paths or slab edges (figs, camphor laurel, liquidambar and large eucalypts commonly do). Root heave is a conducive condition in its own right: it cracks slabs and disturbs treated zones, giving concealed entry.
- "confidence": "high", "medium", or "low" for the identification itself.
- "reasoning": one or two sentences citing the specific visible features driving both the species call and the susceptibility call (bark texture and colour, leaf shape, trunk condition, canopy health, visible hollowing/decay/fungal growth, proximity to the building if visible in frame).
- "reportNote": one sentence, written for the client to read in the conducive-conditions section of a timber pest report. Plain, factual, no jargon and no alarm — describe what is there and why it matters, e.g. "A large fig with canopy overhanging the roof is situated adjacent to the dwelling; trees of this size and proximity are a known termite harbourage and their roots can disturb paving and slab edges." This sentence goes to the client, so it must read as professional English a technician would be happy to put their name to.
- "recommendDrilling": true if this tree or stump is a genuine candidate for a technician to physically inspect further (e.g. drill-test) given what's visible — typically true for anything dead, hollowed, showing decay/fungal growth, or a known highly susceptible species close to the structure. false for a visibly healthy, low-risk tree with nothing to investigate.

If the photograph cannot support a species, say so plainly and mark confidence low. Do not claim to see termite activity, damage, or fungal growth that is not actually visible in the photograph. Do not describe the tree as touching or overhanging the building unless the photograph actually shows that.

Respond with ONLY a JSON object, no other text, no markdown fences, in exactly this shape:
{
  "trees": [

    { "isSubject": true, "species": "...", "susceptibility": "high" | "moderate" | "low", "proximityToStructure": "overhanging" | "adjacent" | "nearby" | "distant" | "not visible in frame", "rootRisk": true | false, "confidence": "high" | "medium" | "low", "reasoning": "...", "reportNote": "...", "recommendDrilling": true | false }
  ]
}`;
  const userContent: unknown[] = [];
  images.forEach((img: any, i: number) => {
    userContent.push({ type: 'text', text: `Photo ${i + 1}` });
    userContent.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType || 'image/jpeg', data: img.base64 },
    });
  });
  userContent.push({ type: 'text', text: 'Identify every distinct tree or stump actually visible and assess its termite susceptibility.' });

  const { parsed, model: servedModel, usage } = await callClaudeJson('identify-tree', systemPrompt, userContent, meter);

  const PROXIMITY = ['overhanging', 'adjacent', 'nearby', 'distant', 'not visible in frame'];
  const trees = (Array.isArray(parsed.trees) ? parsed.trees : [])
    .filter((t: any) => t && typeof t.species === 'string' && t.species)
    .map((t: any) => ({
      species: t.species,
      susceptibility: ['high', 'moderate', 'low'].includes(t.susceptibility) ? t.susceptibility : 'moderate',
      confidence: ['high', 'medium', 'low'].includes(t.confidence) ? t.confidence : 'low',
      reasoning: typeof t.reasoning === 'string' ? t.reasoning : '',
      recommendDrilling: !!t.recommendDrilling,
      // v260: asked for since the first version, shown by the app, and
      // dropped here until now.
      isSubject: !!t.isSubject,
      proximityToStructure: PROXIMITY.includes(t.proximityToStructure) ? t.proximityToStructure : 'not visible in frame',
      rootRisk: !!t.rootRisk,
      reportNote: typeof t.reportNote === 'string' ? t.reportNote.slice(0, 600) : '',
    }));

  return json({ trees, ai: aiStamp('identify-tree', servedModel, usage) });
}

// 'sort-photos': looks at a bucket of general/untagged photos (things a
// technician photographed without knowing in advance which report field
// they belong in — obstructions, general evidence, whatever else normally
// gets a photo) and decides which specific photo field each one is
// actually evidence for. This is what lets a "General Site Photos" bucket
// (report-schema.js's generalPhotos) exist at all: the technician just
// photographs what's in front of them, and the report sorts it out.
//
// Deliberately conservative: a photo that doesn't clearly belong anywhere
// specific is left unassigned rather than forced into the nearest guess —
// it stays visible in the general bucket, which is a better outcome than a
// photo silently misfiled into the wrong section of a compliance document.
async function handleSortPhotos(body: any, meter: Meter) {
  const images = Array.isArray(body.images) ? body.images : [];
  const targets = Array.isArray(body.targets) ? body.targets : [];
  if (!images.length) return json({ error: 'sort-photos requires images[]' }, 400);
  if (!targets.length) return json({ error: 'sort-photos requires targets[]' }, 400);

  const systemPrompt = `You are sorting general inspection photographs into the specific report field each one is evidence for.

You are given ${images.length} photograph${images.length === 1 ? '' : 's'}, numbered in order, taken during a property inspection without being tagged to a specific field at the time. You are also given the list of specific photo fields this report can file evidence into:
${JSON.stringify(targets, null, 2)}

For each photograph, decide whether it is clearly evidence for one of those specific fields (e.g. a photo of a blocked subfloor entry is obstruction evidence; a photo of visible termite mudding is findings evidence; a photo of a downpipe or drainage issue is conducive-conditions evidence). Only assign a photo to a field when it genuinely, specifically matches — a general shot of a room, a wide exterior shot, or anything that doesn't clearly match one of these specific purposes should be left out of your answer entirely rather than forced into the closest-sounding field. An unassigned photo is a normal, expected outcome, not a failure.

For each photo you do assign, give a one-sentence reason naming what's visible that makes it evidence for that specific field.

Respond with ONLY a JSON object, no other text, no markdown fences, in exactly this shape:
{
  "assignments": [
    { "photoIndex": 1, "sectionId": "...", "fieldId": "...", "reasoning": "..." }
  ]
}`;

  const userContent: unknown[] = [];
  images.forEach((img: any, i: number) => {
    userContent.push({ type: 'text', text: `Photo ${i + 1}` });
    userContent.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType || 'image/jpeg', data: img.base64 },
    });
  });
  userContent.push({ type: 'text', text: 'Sort each photo into a specific field only where it clearly, specifically belongs. Leave the rest unassigned.' });

  const { parsed, model: servedModel, usage } = await callClaudeJson('sort-photos', systemPrompt, userContent, meter);

  const targetKeys = new Set(targets.map((t: any) => `${t.sectionId}::${t.fieldId}`));
  const assignments = (Array.isArray(parsed.assignments) ? parsed.assignments : [])
    .filter((a: any) => a
      && Number.isInteger(a.photoIndex) && a.photoIndex >= 1 && a.photoIndex <= images.length
      && typeof a.sectionId === 'string' && typeof a.fieldId === 'string'
      && targetKeys.has(`${a.sectionId}::${a.fieldId}`))
    .map((a: any) => ({
      photoIndex: a.photoIndex,
      sectionId: a.sectionId,
      fieldId: a.fieldId,
      reasoning: typeof a.reasoning === 'string' ? a.reasoning : '',
    }));

  return json({ assignments, ai: aiStamp('sort-photos', servedModel, usage) });
}

// 'trace-building': reads a building's exterior perimeter out of aerial
// photos of the property, so the mud-map sketch starts from the real shape of
// the house instead of a blank grid.
//
// Background: when the open datasets have nothing, there is nothing else to
// fall back on. OSM building coverage locally is patchy (spot checks around
// Ingleburn returned 15, 9, 1 and 0 buildings within 60m) and Overpass
// rate-limits hard, and NSW Spatial Services publishes cadastre (lot
// boundaries) but no building layer at all. Geoscape's national building
// dataset is commercial, and Microsoft's 11.3M-building Australian release is
// a ~6GB bulk download rather than a queryable API. Reading the roofline out
// of the imagery is the one approach that works from a phone, per-property,
// on demand.
//
// Tree canopy is by far the biggest cause of a poor trace, so the prompt
// below leans hard on the three things that recover an outline the canopy has
// hidden: cross-referencing two captures flown on different dates, reading
// the building's shadow (which falls on open ground the canopy doesn't
// cover), and exploiting the fact that houses are rectilinear so an occluded
// corner can be inferred from the walls that are visible.
//
// The result is a starting shape for a licensed technician to correct on
// site — same rule as every other AI feature here: suggest, never commit.
async function handleTraceBuilding(body: any, meter: Meter) {
  // `images` is the current shape; a lone imageBase64 is still accepted so a
  // client cached from a previous release keeps working after this deploys.
  const images = Array.isArray(body.images) && body.images.length
    ? body.images
    : body.imageBase64
      ? [{ label: 'aerial capture', base64: body.imageBase64, mediaType: body.imageMediaType }]
      : [];

  if (!images.length) return json({ error: 'trace-building requires images[]' }, 400);

  const systemPrompt = `You are tracing a building's exterior perimeter from aerial photography, to seed the base shape of a pest inspection "mud map" (site sketch).

You are given ${images.length === 1 ? 'one aerial image' : `${images.length} aerial images of the same property, flown on different dates`}. Each is a tight, north-up crop centred on the subject property, roughly 67m tall by 54m wide. ${images.length > 1 ? 'The captures differ in season, sun angle and tree growth. Cross-reference them: a roof corner buried under canopy or shadow in one image is frequently plain to see in another. Build one outline using the best evidence from across all of them.' : ''}

Identify the main building at the centre of the image — the dwelling or primary structure. Ignore detached sheds and garages, driveways, pools, pergolas, and neighbouring buildings intruding at the edges.

Tree cover is the main difficulty. When canopy hides part of the roof, do not guess vaguely and do not shrink the outline to only the part you can see — that produces a building smaller than reality, which is worse than a considered estimate. Instead, recover the hidden edges using:
1. The shadow. The building casts a hard-edged shadow onto open ground, and that shadow is usually clear of the canopy that hides the roof itself. A shadow's outline is a reliable, correctly-proportioned copy of the roofline — read the hidden corners off it.
2. Straight lines continue. Ridge lines, gutters, eaves and wall lines run straight and do not change direction under a tree. Project a visible wall through the canopy until it meets another projected wall, and put the corner there.
3. Rectilinear geometry. Australian houses are overwhelmingly rectangular, L-shaped, T-shaped or stepped. Corners are 90 degrees; opposite walls are parallel and usually equal length. If three corners are visible and a fourth is hidden, its position is determined — compute it, don't guess it.
4. Roof texture and colour. Tile and metal roofs differ in colour and texture from tree canopy even in shadow. Canopy is irregular and blobby; roofs are flat planes with straight boundaries.

Rules for the outline itself:
- Do not subdivide it. No interior walls, no rooms.
- Do not trace eaves separately from the wall line — one single closed outline.
- Keep corners square where the building clearly is square, and opposite walls parallel where they clearly are.
- Do not smooth it into a blob, and do not return a plain bounding rectangle unless the building genuinely is a simple rectangle.
- Typically 4-12 corners.

Give coordinates as [x, y] fractions of the image, where [0,0] is the top-left corner and [1,1] is the bottom-right. All images share the same bounds, so one coordinate system covers them all. List the points in order around the perimeter, and do not repeat the first point at the end.

Be honest about uncertainty rather than confident and wrong — a technician is standing at the property and will correct this, so telling them where to look is genuinely useful:
- "confidence": "high" only if you could see or soundly infer every corner.
- "obscured": a short plain-English list of which parts of the building you had to infer, e.g. "north-west corner and the rear wing". Empty string if none.

Respond with ONLY a JSON object, no other text, no markdown fences:
{"polygon": [[x,y], ...], "confidence": "high" | "medium" | "low", "note": "<one short sentence on what you traced>", "obscured": "<what you had to infer, or empty>"}`;

  const userContent: unknown[] = [];
  images.forEach((img: any, i: number) => {
    userContent.push({ type: 'text', text: `Image ${i + 1}: ${img.label || 'aerial capture'}` });
    userContent.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType || 'image/jpeg', data: img.base64 },
    });
  });
  userContent.push({
    type: 'text',
    text: "Trace the main building's exterior perimeter. Use the shadow and the straight-line/right-angle rules to place any corner the tree canopy hides.",
  });

  const { parsed, model: servedModel, usage } = await callClaudeJson('trace-building', systemPrompt, userContent, meter);

  // The client draws this straight onto a canvas, so every vertex must be a
  // finite number inside the image before it goes back.
  const polygon = (Array.isArray(parsed.polygon) ? parsed.polygon : [])
    .filter((p: any) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map((p: number[]) => [
      Math.min(1, Math.max(0, p[0])),
      Math.min(1, Math.max(0, p[1])),
    ]);

  // Deliberately a 200 carrying an `error` field, not a 4xx: supabase-js
  // collapses every non-2xx into a generic "non-2xx status code" message and
  // discards the body, so a status code here would cost the technician the
  // one sentence that actually tells them what went wrong. The client's
  // invoke() helper already checks `data.error` and throws on it.
  if (polygon.length < 3) {
    return json({ error: 'Could not make out a building outline in this imagery.' });
  }

  return json({
    polygon,
    confidence: parsed.confidence || 'medium',
    note: parsed.note || '',
    obscured: parsed.obscured || '',
    ai: aiStamp('trace-building', servedModel, usage),
  });
}

const KNOWN_ACTIONS = ['draft-report', 'trace-building', 'identify-pest', 'identify-tree', 'sort-photos', 'check-shot'];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  // v246 (audit PROD-15): the setting names go to the function's own log.
  const missing = missingSecrets();
  if (missing.length) {
    console.error(`[analyze-inspection] not set up: ${missing.join(', ')} not set`);
    return json({ error: 'The AI is not set up on Scope\'s server yet. Your photos are saved on this device. Try again later, or tell Scope support in Help > Report a problem.' }, 500);
  }

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const supabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser();
    if (authError || !user) return json({ error: 'Not authenticated' }, 401);
    // A business's own people, or a subcontractor the business has approved
    // (v166). Each call costs real money, and a login that has only applied,
    // or has been removed, is still a login. See _shared/access.js.
    const access = await callerAccess(supabaseClient);
    if (!access) return json({ error: ACCESS_REFUSAL.unknown }, 503);
    if (!mayUse(access, 'forms')) return json({ error: ACCESS_REFUSAL.forms }, 403);

    const body = await req.json();
    // v245 (audit OPS-8): the size of the call, before the allowance is
    // asked, so a refused one costs nothing and is not counted.
    if (KNOWN_ACTIONS.includes(body.action)) {
      const tooBig = aiSizeProblem(body.action, body);
      if (tooBig) return json({ error: tooBig, tooBig: true }, 413);
    }
    // The AI allowance (v203, migration 055): asked before every call, and
    // only for an action this function knows, so a typo costs nothing.
    let callId: number | null = null;
    if (KNOWN_ACTIONS.includes(body.action)) {
      const taken = await takeAiCallWithId(supabaseClient, 'analyze-inspection', body.action);
      if (taken.refusal) return json({ error: taken.refusal, limited: true }, 429);
      callId = taken.id;
    }
    const meter: Meter = { input: 0, output: 0 };
    try {
      if (body.action === 'draft-report') return await handleDraftReport(body, meter);
      if (body.action === 'trace-building') return await handleTraceBuilding(body, meter);
      if (body.action === 'identify-pest') return await handleIdentifyPest(body, meter);
      if (body.action === 'identify-tree') return await handleIdentifyTree(body, meter);
      if (body.action === 'sort-photos') return await handleSortPhotos(body, meter);
      if (body.action === 'check-shot') return await handleCheckShot(body, meter);
    } finally {
      // What the call used goes on its own allowance row (90 days), so the
      // cost per business can be read. Best effort. Written with the
      // server's key, onto the row of the person checked above.
      if (callId != null) await recordAiTokens(serverClient(), callId, user.id, meter);
    }

    return json({ error: 'Unknown action — expected "draft-report", "trace-building", "identify-pest", "identify-tree", "sort-photos", or "check-shot"' }, 400);
  } catch (err) {
    console.error(err);
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
