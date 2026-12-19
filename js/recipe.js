// The "edit recipe": the only thing the agent produces. normalize() turns any
// loosely written recipe into a safe, complete one; layout() places clips in time.

export const TRANSITIONS = ['cut', 'crossfade', 'fade_black', 'fade_white', 'slide_left', 'slide_right', 'wipe', 'zoom'];
export const EFFECTS = ['shake', 'flash', 'zoom_punch', 'glitch', 'filter', 'letterbox', 'pixelate'];
export const ANIMATIONS = ['none', 'fade', 'pop', 'slide_up', 'typewriter'];

export const FILTER_RANGES = {
  brightness: [0, 3, 1], contrast: [0, 3, 1], saturation: [0, 3, 1], hue: [-180, 180, 0],
  blur: [0, 40, 0], grayscale: [0, 1, 0], sepia: [0, 1, 0], invert: [0, 1, 0],
  temperature: [-1, 1, 0], vignette: [0, 1, 0], grain: [0, 1, 0],
};

const num = (v, lo, hi, def) => {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};
const pick = (v, list, def) => (list.includes(v) ? v : def);
const color = (v, def) =>
  typeof v === 'string' && /^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\))$/i.test(v) ? v : def;
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

function filters(v) {
  const out = {};
  for (const [k, [lo, hi, def]] of Object.entries(FILTER_RANGES)) {
    const n = num(v?.[k], lo, hi, def);
    if (n !== def) out[k] = n;
  }
  return out;
}

function zoom(v) {
  if (!v || typeof v !== 'object') return null;
  const from = num(v.from, 1, 8, 1);
  return { from, to: num(v.to, 1, 8, from), x: num(v.x, 0, 1, 0.5), y: num(v.y, 0, 1, 0.5) };
}

/** A recipe that plays every visual source once, untouched. */
export function defaultRecipe(sources) {
  return normalize({
    clips: sources.filter((s) => s.kind !== 'audio').map((s) => ({ source: s.id, start: 0, end: s.duration })),
  }, sources).recipe;
}

export function normalize(input, sources) {
  const errors = [];
  if (!input || typeof input !== 'object') return { recipe: null, errors: ['The recipe must be a JSON object.'] };
  const byId = new Map(sources.map((s) => [s.id, s]));

  const clips = [];
  list(input.clips).forEach((c, i) => {
    const src = byId.get(Number(c.source));
    if (!src || src.kind === 'audio') {
      errors.push(`clips[${i}].source ${c.source} is not a video or image source.`);
      return;
    }
    const isImage = src.kind === 'image';
    const max = isImage ? 600 : src.duration;
    let start = num(c.start, 0, max, 0);
    let end = num(c.end, 0, max, isImage ? start + 3 : max);
    const freeze = num(c.freeze, 0, 60, 0);
    if (freeze) end = start;
    else if (end - start < 0.04) {
      errors.push(`clips[${i}] is empty: start ${c.start}, end ${c.end}, source length ${src.duration.toFixed(2)}s.`);
      return;
    }
    const t = c.transition || {};
    clips.push({
      source: src.id, start, end, freeze,
      speed: num(c.speed, 0.25, 4, 1),
      volume: num(c.volume, 0, 2, 1),
      fit: pick(c.fit, ['cover', 'contain', 'blur'], null),
      focus: { x: num(c.focus?.x, 0, 1, 0.5), y: num(c.focus?.y, 0, 1, 0.5) },
      zoom: zoom(c.zoom),
      filters: filters(c.filters),
      rotate: pick(Number(c.rotate), [0, 90, 180, 270], 0),
      flipH: !!c.flipH, flipV: !!c.flipV,
      transition: {
        type: pick(t.type, TRANSITIONS, 'cut'),
        duration: num(t.duration, 0, 3, 0.5),
      },
    });
  });
  if (!clips.length) errors.push('The recipe has no usable clips.');

  const recipe = {
    aspect: pick(input.aspect, ['source', '16:9', '9:16', '1:1', '4:5'], 'source'),
    resolution: pick(Number(input.resolution), [480, 720, 1080], 720),
    fps: pick(Number(input.fps), [24, 25, 30, 60], 30),
    fit: pick(input.fit, ['cover', 'contain', 'blur'], 'cover'),
    background: color(input.background, '#000000'),
    clips,
    filters: filters(input.filters),
    effects: list(input.effects).filter((e) => EFFECTS.includes(e.type)).map((e) => ({
      type: e.type,
      start: num(e.start, 0, 36000, 0),
      duration: num(e.duration, 0.05, 36000, 0.5),
      intensity: num(e.intensity, 0, 1, 0.5),
      x: num(e.x, 0, 1, 0.5), y: num(e.y, 0, 1, 0.5),
      filters: filters(e.filters),
    })),
    texts: list(input.texts).filter((t) => t.text).map((t) => {
      const start = num(t.start, 0, 36000, 0);
      return {
        text: String(t.text).slice(0, 500),
        start,
        end: Math.max(start + 0.1, num(t.end, 0, 36000, start + 3)),
        x: num(t.x, 0, 1, 0.5), y: num(t.y, 0, 1, 0.82),
        size: num(t.size, 0.015, 0.3, 0.06),
        color: color(t.color, '#ffffff'),
        background: t.background ? color(t.background, null) : null,
        stroke: t.stroke ? color(t.stroke, null) : null,
        font: pick(t.font, ['sans', 'serif', 'mono', 'impact'], 'sans'),
        bold: t.bold !== false,
        animation: pick(t.animation, ANIMATIONS, 'fade'),
      };
    }),
    overlays: list(input.overlays).filter((o) => byId.get(Number(o.source))?.kind === 'image').map((o) => {
      const start = num(o.start, 0, 36000, 0);
      return {
        source: Number(o.source), start,
        end: Math.max(start + 0.1, num(o.end, 0, 36000, 36000)),
        x: num(o.x, 0, 1, 0.88), y: num(o.y, 0, 1, 0.12),
        width: num(o.width, 0.02, 1, 0.18),
        opacity: num(o.opacity, 0, 1, 1),
      };
    }),
    music: null,
    fadeIn: num(input.fadeIn, 0, 10, 0),
    fadeOut: num(input.fadeOut, 0, 10, 0),
  };

  const m = input.music;
  if (m && typeof m === 'object') {
    const src = byId.get(Number(m.source));
    if (!src || !src.hasAudio) errors.push(`music.source ${m.source} is not a source with audio.`);
    else recipe.music = {
      source: src.id,
      offset: num(m.offset, 0, src.duration, 0),
      volume: num(m.volume, 0, 2, 0.6),
      fadeIn: num(m.fadeIn, 0, 20, 0.5),
      fadeOut: num(m.fadeOut, 0, 20, 1.5),
      duck: num(m.duck, 0, 1, 0),
    };
  }
  return { recipe, errors };
}

/** Where each clip lands on the output timeline. Transitions overlap neighbours. */
export function layout(recipe) {
  const segments = [];
  let cursor = 0;
  recipe.clips.forEach((clip, index) => {
    const duration = clip.freeze || (clip.end - clip.start) / clip.speed;
    const prev = segments[index - 1];
    let overlap = 0;
    if (prev && clip.transition.type !== 'cut') {
      overlap = Math.max(0, Math.min(clip.transition.duration, duration / 2, prev.duration / 2));
    }
    const start = cursor - overlap;
    segments.push({ index, clip, start, end: start + duration, duration, overlap });
    cursor = start + duration;
  });
  return { segments, duration: cursor };
}

export function sourceTime(seg, t) {
  const { clip } = seg;
  if (clip.freeze) return clip.start;
  return Math.min(clip.end - 0.001, Math.max(clip.start, clip.start + (t - seg.start) * clip.speed));
}

export function activeSegments(plan, t) {
  return plan.segments.filter((s) => t >= s.start && t < s.end);
}

export function outputSize(recipe, sources) {
  let ratio;
  if (recipe.aspect === 'source') {
    const first = sources.find((s) => s.id === recipe.clips[0]?.source);
    const turned = recipe.clips[0]?.rotate % 180 !== 0;
    ratio = first ? (turned ? first.height / first.width : first.width / first.height) : 16 / 9;
  } else {
    const [a, b] = recipe.aspect.split(':').map(Number);
    ratio = a / b;
  }
  const short = recipe.resolution;
  const even = (n) => Math.round(n / 2) * 2;
  return ratio >= 1
    ? { width: even(short * ratio), height: short }
    : { width: short, height: even(short / ratio) };
}
