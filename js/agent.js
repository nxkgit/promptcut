// The editing agent. It reads your description, looks at frames when it needs to,
// and returns an edit recipe. Calls go straight from this browser to Anthropic.
import { normalize, layout, FILTER_RANGES, TRANSITIONS, EFFECTS, ANIMATIONS } from './recipe.js';
import { grabFrame } from './media.js';

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (best)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (cheaper)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest)' },
];

const filterDocs = Object.entries(FILTER_RANGES).map(([k, [lo, hi, d]]) => `${k} ${lo}..${hi} (default ${d})`).join(', ');

const SYSTEM = `You are the video editor inside PromptCut, a browser editing tool. The user describes an edit; you carry it out exactly by writing an edit recipe. Do what they asked and nothing extra: no unrequested filters, text, transitions or music.

RECIPE (JSON)
{
  "aspect": "source" | "16:9" | "9:16" | "1:1" | "4:5",
  "resolution": 480 | 720 | 1080,   // short side; default 720
  "fps": 24 | 25 | 30 | 60,
  "fit": "cover" | "contain" | "blur",   // blur = whole picture over a blurred copy
  "background": "#000000",
  "clips": [ {                       // played in this order
    "source": <id>, "start": <sec in source>, "end": <sec in source>,
    "speed": 0.25..4, "volume": 0..2,
    "freeze": <sec>,                 // hold the frame at "start" for this long
    "fit": ..., "focus": {"x":0..1,"y":0..1},   // which part survives cropping
    "zoom": {"from":1..8,"to":1..8,"x":0..1,"y":0..1},   // animated over the clip
    "filters": {...}, "rotate": 0|90|180|270, "flipH": bool, "flipV": bool,
    "transition": {"type": ${TRANSITIONS.map((t) => `"${t}"`).join('|')}, "duration": 0..3}   // INTO this clip
  } ],
  "filters": {...},                  // whole video
  "effects": [ {"type": ${EFFECTS.map((t) => `"${t}"`).join('|')}, "start": sec, "duration": sec, "intensity": 0..1, "x":0..1, "y":0..1, "filters": {...} } ],
  "texts": [ {"text": "...", "start": sec, "end": sec, "x":0..1, "y":0..1, "size": fraction of height (0.06 normal), "color": "#fff", "background": "rgba(0,0,0,0.6)" or null, "stroke": "#000" or null, "font": "sans"|"serif"|"mono"|"impact", "bold": bool, "animation": ${ANIMATIONS.map((t) => `"${t}"`).join('|')}} ],
  "overlays": [ {"source": <image id>, "start": sec, "end": sec, "x":0..1, "y":0..1, "width": fraction of width, "opacity": 0..1} ],
  "music": {"source": <audio or video id>, "offset": sec, "volume": 0..2, "fadeIn": sec, "fadeOut": sec, "duck": 0..1} or null,
  "fadeIn": sec, "fadeOut": sec
}
Filter keys: ${filterDocs}. Filter effects (type "filter") apply "filters" during that time window.

TIMING
- clips[].start/end are seconds in the SOURCE file. effects, texts and overlays are seconds on the OUTPUT timeline.
- A clip lasts (end-start)/speed. A transition other than "cut" overlaps the two clips, shortening the output by its duration.
- To remove part of a video, split it into several clips around the removed part.
- To remove silences, use the silence list and keep about 0.1s of padding around speech.

LIMITS
You cannot generate images or video, transcribe speech, track objects, or remove backgrounds. If the request needs one of these, do everything else and say what was left out. You see still frames only, not motion or sound beyond the silence list; if the request depends on spoken words you cannot know their timing, so say so.`;

const TOOLS = [
  {
    name: 'view_frames',
    description: 'Look at still frames from a source at specific times. Use it to find the moment the user described before cutting.',
    input_schema: {
      type: 'object',
      properties: {
        source: { type: 'integer' },
        times: { type: 'array', items: { type: 'number' }, description: 'Up to 8 times in seconds.' },
      },
      required: ['source', 'times'],
      additionalProperties: false,
    },
  },
  {
    name: 'apply_edit',
    description: 'Apply the finished edit. Always send the complete recipe, not a patch.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: {
        recipe: { type: 'object', description: 'The complete edit recipe.' },
        summary: { type: 'string', description: 'Plain-language list of what you did, and anything you could not do.' },
      },
      required: ['recipe', 'summary'],
      additionalProperties: false,
    },
  },
];

export function describeProject(sources, recipe) {
  const lines = sources.map((s) => {
    const bits = [`id ${s.id}: ${s.kind} "${s.name}"`];
    if (s.kind !== 'image') bits.push(`${s.duration.toFixed(2)}s`);
    if (s.kind !== 'audio') bits.push(`${s.width}x${s.height}`);
    if (s.kind !== 'image') bits.push(s.hasAudio ? `silences: ${JSON.stringify(s.silences)}` : 'no audio');
    return bits.join(', ');
  });
  let text = `SOURCES\n${lines.join('\n') || '(none)'}`;
  if (recipe) text += `\n\nCURRENT RECIPE (output is ${layout(recipe).duration.toFixed(2)}s)\n${JSON.stringify(recipe)}`;
  return text;
}

async function frameBlocks(source, times) {
  const blocks = [];
  for (const time of times) {
    const t = Math.max(0, Math.min(Number(time) || 0, Math.max(0, source.duration - 0.05)));
    blocks.push({ type: 'text', text: `source ${source.id} at ${t.toFixed(2)}s:` });
    blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await grabFrame(source, t) } });
  }
  return blocks;
}

async function createClient(apiKey) {
  const { default: Anthropic } = await import('https://esm.sh/@anthropic-ai/sdk@1.23.0');
  // The key is the user's own, entered in their own browser.
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
}

export async function runAgent({ apiKey, model, instruction, sources, recipe, shareFrames, onStatus = () => {}, signal, client }) {
  client ||= await createClient(apiKey);

  const content = [{ type: 'text', text: describeProject(sources, recipe) }];
  if (shareFrames) {
    onStatus('Looking at your footage…');
    for (const s of sources) {
      if (s.kind === 'audio') continue;
      const n = s.kind === 'image' ? 1 : Math.min(6, Math.max(2, Math.ceil(s.duration / 5)));
      content.push(...await frameBlocks(s, Array.from({ length: n }, (_, i) => ((i + 0.5) * s.duration) / n)));
    }
  }
  content.push({ type: 'text', text: `EDIT REQUEST\n${instruction}` });
  const messages = [{ role: 'user', content }];
  const tools = shareFrames ? TOOLS : TOOLS.filter((t) => t.name !== 'view_frames');

  for (let turn = 0; turn < 8; turn++) {
    onStatus(turn ? 'Refining the edit…' : 'Planning the edit…');
    const params = {
      model, max_tokens: 32000, system: SYSTEM, tools, messages,
      thinking: { type: 'adaptive' }, output_config: { effort: 'medium' },
    };
    // Opus and Sonnet 5.5 can decline a request; let the API retry on a fallback model.
    if (model !== 'claude-haiku-5-5') {
      params.betas = ['server-side-fallback-2026-07-01'];
      params.fallbacks = 'default';
    }
    const reply = await client.beta.messages.stream(params, { signal }).finalMessage();

    if (reply.stop_reason === 'refusal') throw new Error('Claude declined this request.');
    if (reply.stop_reason === 'max_tokens') throw new Error('The edit was too long to finish. Ask for it in smaller steps.');
    messages.push({ role: 'assistant', content: reply.content });

    const calls = reply.content.filter((b) => b.type === 'tool_use');
    if (!calls.length) {
      // Claude answered in words, usually to ask a question.
      return { recipe: null, summary: reply.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() };
    }

    const results = [];
    for (const call of calls) {
      const fail = (message) => results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: message });
      if (call.name === 'view_frames' && shareFrames) {
        const source = sources.find((s) => s.id === call.input?.source && s.kind !== 'audio');
        if (!source || !Array.isArray(call.input.times)) { fail('Unknown source or missing times.'); continue; }
        onStatus(`Checking frames in ${source.name}…`);
        results.push({ type: 'tool_result', tool_use_id: call.id, content: await frameBlocks(source, call.input.times.slice(0, 8)) });
      } else if (call.name === 'apply_edit') {
        const { recipe: next, errors } = normalize(call.input?.recipe, sources);
        if (errors.length) { fail(`The recipe was not applied:\n${errors.join('\n')}`); continue; }
        return { recipe: next, summary: String(call.input.summary || 'Edit applied.') };
      } else {
        fail('Unknown tool.');
      }
    }
    messages.push({ role: 'user', content: results });
  }
  throw new Error('The agent did not finish. Try describing the edit more specifically.');
}

/** For people without an API key: paste this into any Claude chat. */
export function manualPrompt(instruction, sources, recipe) {
  return `${SYSTEM}

You have no tools in this chat. Reply with ONLY the complete recipe as one JSON code block. If I attached screenshots, use them to locate moments.

${describeProject(sources, recipe)}

EDIT REQUEST
${instruction}`;
}

export function parsePasted(text, sources) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  if (from < 0 || to <= from) return { recipe: null, errors: ['No JSON found in that text.'] };
  let data;
  try {
    data = JSON.parse(text.slice(from, to + 1));
  } catch (e) {
    return { recipe: null, errors: [`That JSON does not parse: ${e.message}`] };
  }
  return normalize(data.recipe || data, sources);
}
