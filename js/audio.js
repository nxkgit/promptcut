// Mixes the whole soundtrack up front, so preview and export are identical.
// Note: changing clip speed also changes pitch.
import { RATE, LEVEL_STEP } from './media.js';

export async function mixAudio(recipe, plan, sources) {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(plan.duration * RATE)), RATE);

  const master = ctx.createGain();
  master.connect(ctx.destination);
  if (recipe.fadeIn) {
    master.gain.setValueAtTime(0, 0);
    master.gain.linearRampToValueAtTime(1, Math.min(recipe.fadeIn, plan.duration));
  }
  if (recipe.fadeOut) {
    master.gain.setValueAtTime(1, Math.max(recipe.fadeIn, plan.duration - recipe.fadeOut));
    master.gain.linearRampToValueAtTime(0, plan.duration);
  }

  for (const seg of plan.segments) {
    const { clip } = seg;
    const src = byId.get(clip.source);
    if (!src.audio || clip.freeze || !clip.volume) continue;
    const next = plan.segments[seg.index + 1];
    const node = ctx.createBufferSource();
    node.buffer = src.audio;
    node.playbackRate.value = clip.speed;
    const gain = ctx.createGain();
    const fadeIn = Math.max(0.01, seg.overlap);
    const fadeOut = Math.max(0.01, next?.overlap || 0);
    gain.gain.setValueAtTime(0, seg.start);
    gain.gain.linearRampToValueAtTime(clip.volume, seg.start + fadeIn);
    gain.gain.setValueAtTime(clip.volume, Math.max(seg.start + fadeIn, seg.end - fadeOut));
    gain.gain.linearRampToValueAtTime(0, seg.end);
    node.connect(gain).connect(master);
    node.start(seg.start, clip.start);
    node.stop(seg.end);
  }

  const m = recipe.music;
  if (m) {
    const node = ctx.createBufferSource();
    node.buffer = byId.get(m.source).audio;
    node.loop = true;
    const gain = ctx.createGain();
    const fadeIn = Math.min(m.fadeIn, plan.duration / 2);
    const fadeOut = Math.min(m.fadeOut, plan.duration / 2);
    gain.gain.setValueAtTime(fadeIn ? 0 : m.volume, 0);
    if (fadeIn) gain.gain.linearRampToValueAtTime(m.volume, fadeIn);
    gain.gain.setValueAtTime(m.volume, plan.duration - fadeOut);
    gain.gain.linearRampToValueAtTime(fadeOut ? 0 : m.volume, plan.duration);
    const duck = ctx.createGain();
    if (m.duck) {
      for (let t = 0; t < plan.duration; t += LEVEL_STEP) {
        const talking = plan.segments.some((seg) => {
          const src = byId.get(seg.clip.source);
          if (t < seg.start || t >= seg.end || !src.levels || seg.clip.freeze || !seg.clip.volume) return false;
          const at = seg.clip.start + (t - seg.start) * seg.clip.speed;
          return src.levels[Math.floor(at / LEVEL_STEP)] >= src.threshold * 2;
        });
        duck.gain.setTargetAtTime(talking ? 1 - m.duck : 1, t, talking ? 0.05 : 0.3);
      }
    }
    node.connect(gain).connect(duck).connect(master);
    node.start(0, m.offset);
  }

  return ctx.startRendering();
}
