// UI wiring and live preview.
import { normalize, layout, sourceTime, activeSegments, outputSize, defaultRecipe } from './recipe.js';
import { loadSource, makeVideo, seek } from './media.js';
import { createRenderer } from './render.js';
import { mixAudio } from './audio.js';
import { runAgent, manualPrompt, parsePasted, MODELS } from './agent.js';

const $ = (id) => document.getElementById(id);
const canvas = $('preview');
const renderer = createRenderer(canvas);

const state = {
  sources: [], recipe: null, plan: null, history: [], nextId: 1,
  time: 0, playing: false, audio: null, audioDirty: true,
  videos: new Map(), busy: null, exporting: null,
};
let audioContext, audioNode, startedAt = 0, drawToken = 0, playToken = 0;

const images = () => new Map(state.sources.filter((s) => s.bitmap).map((s) => [s.id, s.bitmap]));
const clock = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

function say(text, kind = 'agent') {
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  el.textContent = text;
  $('log').append(el);
  el.scrollIntoView({ block: 'nearest' });
  return el;
}

/* ---------- preview ---------- */

// Two <video> elements per source, so a transition can show the same file twice.
function videoFor(seg) {
  const key = `${seg.clip.source}:${seg.index % 2}`;
  if (!state.videos.has(key)) {
    const src = state.sources.find((s) => s.id === seg.clip.source);
    state.videos.set(key, makeVideo(src.url));
  }
  return state.videos.get(key);
}

function frameFor(seg) {
  const src = state.sources.find((s) => s.id === seg.clip.source);
  if (src.kind === 'image') return { image: src.bitmap, width: src.width, height: src.height };
  const v = videoFor(seg);
  return v.readyState >= 2 ? { image: v, width: v.videoWidth, height: v.videoHeight } : null;
}

function paint() {
  if (!state.recipe) return;
  const frames = new Map(activeSegments(state.plan, state.time).map((s) => [s.index, frameFor(s)]));
  renderer.render(state.recipe, state.plan, state.time, frames, images());
  $('time').textContent = `${clock(state.time)} / ${clock(state.plan.duration)}`;
  $('scrub').value = state.plan.duration ? (state.time / state.plan.duration) * 1000 : 0;
  $('playhead').style.left = `${(state.time / state.plan.duration) * 100}%`;
}

async function showStill(time) {
  if (!state.recipe) return;
  const token = ++drawToken;
  state.time = Math.max(0, Math.min(time, state.plan.duration - 0.001));
  await Promise.all(activeSegments(state.plan, state.time).map((seg) => {
    const src = state.sources.find((s) => s.id === seg.clip.source);
    return src.kind === 'video' ? seek(videoFor(seg), sourceTime(seg, state.time)).catch(() => {}) : null;
  }));
  if (token === drawToken) paint();
}

function syncVideos() {
  const used = new Set();
  for (const seg of activeSegments(state.plan, state.time)) {
    if (state.sources.find((s) => s.id === seg.clip.source).kind !== 'video') continue;
    const v = videoFor(seg);
    used.add(v);
    const want = sourceTime(seg, state.time);
    v.playbackRate = seg.clip.speed;
    if (seg.clip.freeze) v.pause();
    else if (v.paused) v.play().catch(() => {});
    if (!v.seeking && Math.abs(v.currentTime - want) > (seg.clip.freeze ? 0.05 : 0.25)) v.currentTime = want;
  }
  const next = state.plan.segments.find((s) => s.start > state.time && s.start - state.time < 1);
  if (next && state.sources.find((s) => s.id === next.clip.source).kind === 'video') {
    const v = videoFor(next);
    if (!used.has(v)) {
      used.add(v);
      v.pause();
      if (!v.seeking && Math.abs(v.currentTime - next.clip.start) > 0.1) v.currentTime = next.clip.start;
    }
  }
  for (const v of state.videos.values()) if (!used.has(v)) v.pause();
}

function tick(token) {
  if (!state.playing || token !== playToken) return;
  state.time = audioContext.currentTime - startedAt;
  if (state.time >= state.plan.duration) {
    pause();
    showStill(state.plan.duration);
    return;
  }
  syncVideos();
  paint();
  requestAnimationFrame(() => tick(token));
}

async function play() {
  if (!state.recipe || state.playing) return;
  const token = ++playToken;
  audioContext ||= new AudioContext();
  await audioContext.resume();
  if (state.audioDirty) {
    state.audio = await mixAudio(state.recipe, state.plan, state.sources);
    state.audioDirty = false;
  }
  if (token !== playToken) return;
  if (state.time >= state.plan.duration - 0.05) state.time = 0;
  audioNode = audioContext.createBufferSource();
  audioNode.buffer = state.audio;
  audioNode.connect(audioContext.destination);
  audioNode.start(0, state.time);
  startedAt = audioContext.currentTime - state.time;
  state.playing = true;
  $('play').textContent = 'Pause';
  drawToken++;
  tick(token);
}

function pause() {
  playToken++;
  state.playing = false;
  audioNode?.stop();
  audioNode = null;
  for (const v of state.videos.values()) v.pause();
  $('play').textContent = 'Play';
}

/* ---------- recipe ---------- */

function drawTimeline() {
  const bar = $('clips');
  bar.textContent = '';
  if (!state.recipe) return;
  for (const seg of state.plan.segments) {
    const src = state.sources.find((s) => s.id === seg.clip.source);
    const el = document.createElement('div');
    el.className = 'clip';
    el.style.left = `${(seg.start / state.plan.duration) * 100}%`;
    el.style.width = `${(seg.duration / state.plan.duration) * 100}%`;
    el.style.setProperty('--hue', (seg.clip.source * 67) % 360);
    el.textContent = src.name;
    el.title = `${src.name}: ${seg.clip.start.toFixed(2)}s to ${seg.clip.end.toFixed(2)}s at ${seg.clip.speed}x`;
    bar.append(el);
  }
}

function setRecipe(recipe, { remember = true } = {}) {
  pause();
  if (remember && state.recipe) state.history.push(state.recipe);
  state.recipe = recipe;
  state.plan = recipe ? layout(recipe) : null;
  state.audioDirty = true;
  if (recipe) {
    const { width, height } = outputSize(recipe, state.sources);
    renderer.resize(width, height);
    $('recipe').value = JSON.stringify(recipe, null, 2);
    $('size').textContent = `${width}×${height}, ${recipe.fps} fps`;
  }
  $('undo').disabled = !state.history.length;
  for (const id of ['play', 'scrub', 'export']) $(id).disabled = !recipe;
  $('empty').hidden = !!recipe;
  drawTimeline();
  if (recipe) showStill(Math.min(state.time, state.plan.duration - 0.001));
}

async function addFiles(files) {
  const added = [];
  for (const file of files) {
    const note = say(`Loading ${file.name}…`, 'note');
    try {
      const source = await loadSource(file, state.nextId);
      state.nextId++;
      state.sources.push(source);
      added.push(source);
      const li = document.createElement('li');
      li.textContent = `${source.id}. ${source.name}${source.kind === 'image' ? '' : ` (${clock(source.duration)})`}`;
      $('files').append(li);
      note.remove();
    } catch (error) {
      note.textContent = `Could not load ${file.name}: ${error.message}`;
    }
  }
  const visual = added.filter((s) => s.kind !== 'audio');
  if (!visual.length) return;
  if (!state.recipe) {
    setRecipe(defaultRecipe(state.sources), { remember: false });
    say('Footage loaded. Describe the edit you want, in as much detail as you like.');
  } else {
    const extra = visual.map((s) => ({ source: s.id, start: 0, end: s.duration }));
    setRecipe(normalize({ ...state.recipe, clips: [...state.recipe.clips, ...extra] }, state.sources).recipe);
  }
}

/** A short generated clip (moving shape, counter, beeps) to try the editor with. */
async function makeSample() {
  const MB = await import('https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/+esm');
  const c = document.createElement('canvas');
  c.width = 1280; c.height = 720;
  const g = c.getContext('2d');
  const codec = await MB.getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8'], { width: 1280, height: 720 });
  const format = codec === 'avc' ? new MB.Mp4OutputFormat() : new MB.WebMOutputFormat();
  const audioCodec = await MB.getFirstEncodableAudioCodec(format.getSupportedAudioCodecs());
  const output = new MB.Output({ format, target: new MB.BufferTarget() });
  const video = new MB.CanvasSource(c, { codec, bitrate: MB.QUALITY_MEDIUM });
  const audio = new MB.AudioBufferSource({ codec: audioCodec, bitrate: 96000 });
  output.addVideoTrack(video);
  output.addAudioTrack(audio);
  await output.start();

  const seconds = 8, fps = 30, rate = 48000;
  const buffer = new AudioBuffer({ length: seconds * rate, numberOfChannels: 1, sampleRate: rate });
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    const t = i / rate;
    const silent = (t > 2 && t < 3.5) || (t > 5.5 && t < 6.5);
    data[i] = silent ? 0 : 0.2 * Math.sin(2 * Math.PI * (t < 4 ? 330 : 440) * t);
  }
  await audio.add(buffer);
  for (let i = 0; i < seconds * fps; i++) {
    const t = i / fps;
    g.fillStyle = t < 4 ? '#1d3557' : '#2a9d8f';
    g.fillRect(0, 0, 1280, 720);
    g.fillStyle = '#ffb703';
    g.beginPath();
    g.arc(160 + (t / seconds) * 960, 470, 90, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#fff';
    g.font = '700 150px system-ui';
    g.textAlign = 'center';
    g.fillText(t.toFixed(1), 640, 260);
    await video.add(t, 1 / fps);
  }
  await output.finalize();
  return new File([output.target.buffer], `sample${format.fileExtension}`, { type: format.mimeType.split(';')[0] });
}

/* ---------- agent ---------- */

function setBusy(busy) {
  state.busy = busy;
  $('send').textContent = busy ? 'Stop' : 'Make the edit';
}

async function submit() {
  if (state.busy) { state.busy.abort(); return; }
  const instruction = $('prompt').value.trim();
  if (!instruction) return;
  if (!state.recipe) { say('Add a video or image first.'); return; }
  const apiKey = $('key').value.trim();
  if (!apiKey) {
    say('No API key set. Add one under Settings, or use "Copy prompt for Claude" and paste the reply back.');
    $('settings').open = true;
    return;
  }
  say(instruction, 'user');
  const status = say('Starting…', 'note');
  const controller = new AbortController();
  setBusy(controller);
  try {
    const result = await runAgent({
      apiKey, instruction, sources: state.sources, recipe: state.recipe,
      model: $('model').value, shareFrames: $('frames').checked,
      onStatus: (s) => { status.textContent = s; }, signal: controller.signal,
    });
    if (result.recipe) {
      setRecipe(result.recipe);
      $('prompt').value = '';
    }
    say(result.summary);
  } catch (error) {
    say(controller.signal.aborted ? 'Stopped.' : `Edit failed: ${error.message}`, 'error');
  } finally {
    status.remove();
    setBusy(null);
  }
}

/* ---------- export ---------- */

async function runExport() {
  if (state.exporting) { state.exporting.abort(); return; }
  pause();
  const controller = new AbortController();
  state.exporting = controller;
  $('export').textContent = 'Cancel export';
  $('download').hidden = true;
  try {
    const { exportVideo } = await import('./export.js');
    const result = await exportVideo(state.recipe, state.sources, {
      signal: controller.signal,
      onProgress: (p) => { $('progress').textContent = `Exporting ${Math.round(p * 100)}%`; },
    });
    const link = $('download');
    URL.revokeObjectURL(link.href);
    link.href = URL.createObjectURL(result.blob);
    link.download = `promptcut${result.extension}`;
    link.textContent = `Download ${result.extension.slice(1).toUpperCase()} (${(result.blob.size / 1e6).toFixed(1)} MB)`;
    link.hidden = false;
    $('progress').textContent = 'Done.';
  } catch (error) {
    $('progress').textContent = error.name === 'AbortError' ? 'Export cancelled.' : `Export failed: ${error.message}`;
  } finally {
    state.exporting = null;
    $('export').textContent = 'Export video';
  }
}

/* ---------- wiring ---------- */

for (const m of MODELS) $('model').add(new Option(m.label, m.id));

function store() {
  try {
    if ($('remember').checked) localStorage.setItem('promptcut.key', $('key').value);
    else localStorage.removeItem('promptcut.key');
    localStorage.setItem('promptcut.model', $('model').value);
  } catch { /* storage blocked: keep the key for this page only */ }
}
try {
  $('key').value = localStorage.getItem('promptcut.key') || '';
  $('remember').checked = !!$('key').value;
  $('model').value = localStorage.getItem('promptcut.model') || MODELS[0].id;
} catch { /* ignore */ }
for (const id of ['key', 'remember', 'model']) $(id).addEventListener('change', store);

$('file').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
$('sample').addEventListener('click', async () => {
  $('sample').disabled = true;
  try { await addFiles([await makeSample()]); }
  catch (error) { say(`Could not make a sample: ${error.message}`, 'error'); }
  finally { $('sample').disabled = false; }
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });

$('play').addEventListener('click', () => (state.playing ? pause() : play()));
$('scrub').addEventListener('input', (e) => { pause(); showStill((e.target.value / 1000) * state.plan.duration); });
$('send').addEventListener('click', submit);
$('prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(); });
$('undo').addEventListener('click', () => setRecipe(state.history.pop(), { remember: false }));
$('export').addEventListener('click', runExport);

$('copy').addEventListener('click', async () => {
  if (!state.recipe) { say('Add a video or image first.'); return; }
  const text = manualPrompt($('prompt').value.trim() || '(describe your edit here)', state.sources, state.recipe);
  try {
    await navigator.clipboard.writeText(text);
    say('Copied. Paste it into a Claude chat, then put the reply in "Edit recipe" and press Apply.');
  } catch {
    $('recipe').value = text;
    $('advanced').open = true;
    say('Could not use the clipboard. The prompt is in the "Edit recipe" box for you to copy.');
  }
});
$('apply').addEventListener('click', () => {
  if (!state.sources.length) { say('Add a video or image first.'); return; }
  const { recipe, errors } = parsePasted($('recipe').value, state.sources);
  if (errors.length) { say(errors.join('\n'), 'error'); return; }
  setRecipe(recipe);
  say('Recipe applied.');
});
