// Draws one output frame. Preview and export both call this, so they match.
import { activeSegments } from './recipe.js';

const FONTS = {
  sans: 'system-ui, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, Consolas, monospace',
  impact: 'Impact, "Arial Black", sans-serif',
};

const clamp01 = (n) => Math.min(1, Math.max(0, n));
const ease = (n) => { const p = clamp01(n); return p * p * (3 - 2 * p); };

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const make = () => document.createElement('canvas');
  const layers = [make(), make()];
  const scene = make();
  const scratch = make();
  const grain = make();

  function resize(width, height) {
    for (const c of [canvas, scene, scratch, ...layers]) {
      if (c.width !== width || c.height !== height) { c.width = width; c.height = height; }
    }
    if (grain.width !== 256) {
      grain.width = grain.height = 256;
      const g = grain.getContext('2d');
      const img = g.createImageData(256, 256);
      let seed = 7;
      for (let i = 0; i < img.data.length; i += 4) {
        seed = (seed * 48271) % 2147483647;
        const v = seed % 256;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }
  }

  function cssFilter(f, height) {
    const parts = [];
    const px = height / 720;
    if (f.brightness !== undefined) parts.push(`brightness(${f.brightness})`);
    if (f.contrast !== undefined) parts.push(`contrast(${f.contrast})`);
    if (f.saturation !== undefined) parts.push(`saturate(${f.saturation})`);
    if (f.hue) parts.push(`hue-rotate(${f.hue}deg)`);
    if (f.grayscale) parts.push(`grayscale(${f.grayscale})`);
    if (f.sepia) parts.push(`sepia(${f.sepia})`);
    if (f.invert) parts.push(`invert(${f.invert})`);
    if (f.blur) parts.push(`blur(${f.blur * px}px)`);
    return parts.join(' ') || 'none';
  }

  function tint(g, f, W, H, t) {
    if (f.temperature) {
      g.save();
      g.globalCompositeOperation = 'soft-light';
      g.globalAlpha = Math.abs(f.temperature);
      g.fillStyle = f.temperature > 0 ? '#ff8a00' : '#0070ff';
      g.fillRect(0, 0, W, H);
      g.restore();
    }
    if (f.vignette) {
      const r = Math.hypot(W, H) / 2;
      const grad = g.createRadialGradient(W / 2, H / 2, r * 0.45, W / 2, H / 2, r);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${f.vignette})`);
      g.fillStyle = grad;
      g.fillRect(0, 0, W, H);
    }
    if (f.grain) {
      g.save();
      g.globalCompositeOperation = 'overlay';
      g.globalAlpha = f.grain * 0.5;
      const frame = Math.floor(t * 30);
      const ox = -((frame * 97) % 256), oy = -((frame * 53) % 256);
      for (let y = oy; y < H; y += 256) for (let x = ox; x < W; x += 256) g.drawImage(grain, x, y);
      g.restore();
    }
  }

  /** Place a source image in the frame according to fit, focus, rotation and zoom. */
  function place(g, img, iw, ih, clip, fit, W, H, progress) {
    const turned = clip.rotate % 180 !== 0;
    const bw = turned ? ih : iw, bh = turned ? iw : ih;
    const scale = fit === 'cover' ? Math.max(W / bw, H / bh) : Math.min(W / bw, H / bh);
    const dw = bw * scale, dh = bh * scale;
    const cx = W / 2 - (dw > W ? (clip.focus.x - 0.5) * (dw - W) : 0);
    const cy = H / 2 - (dh > H ? (clip.focus.y - 0.5) * (dh - H) : 0);
    g.save();
    if (clip.zoom) {
      const z = clip.zoom.from + (clip.zoom.to - clip.zoom.from) * ease(progress);
      const zx = clip.zoom.x * W, zy = clip.zoom.y * H;
      g.translate(zx, zy);
      g.scale(z, z);
      g.translate(-zx, -zy);
    }
    g.translate(cx, cy);
    g.scale(clip.flipH ? -1 : 1, clip.flipV ? -1 : 1);
    g.rotate((clip.rotate * Math.PI) / 180);
    g.drawImage(img, (-iw * scale) / 2, (-ih * scale) / 2, iw * scale, ih * scale);
    g.restore();
  }

  function drawClip(layer, recipe, seg, frame, t) {
    const g = layer.getContext('2d');
    const W = layer.width, H = layer.height;
    g.filter = 'none';
    g.fillStyle = recipe.background;
    g.fillRect(0, 0, W, H);
    if (!frame) return;
    const { clip } = seg;
    const fit = clip.fit || recipe.fit;
    const progress = (t - seg.start) / seg.duration;
    const own = cssFilter(clip.filters, H);
    if (fit === 'blur') {
      g.filter = `${own === 'none' ? '' : own} blur(${H / 30}px) brightness(0.6)`;
      place(g, frame.image, frame.width, frame.height, { ...clip, zoom: null }, 'cover', W, H, 0);
    }
    g.filter = own;
    place(g, frame.image, frame.width, frame.height, clip, fit === 'cover' ? 'cover' : 'contain', W, H, progress);
    g.filter = 'none';
    tint(g, clip.filters, W, H, t);
  }

  function transition(g, type, p, out, inn, W, H) {
    const e = ease(p);
    switch (type) {
      case 'crossfade':
        g.drawImage(out, 0, 0);
        g.globalAlpha = p;
        g.drawImage(inn, 0, 0);
        break;
      case 'fade_black':
      case 'fade_white':
        g.drawImage(p < 0.5 ? out : inn, 0, 0);
        g.globalAlpha = 1 - Math.abs(p - 0.5) * 2;
        g.fillStyle = type === 'fade_black' ? '#000' : '#fff';
        g.fillRect(0, 0, W, H);
        break;
      case 'slide_left':
        g.drawImage(out, -e * W, 0);
        g.drawImage(inn, (1 - e) * W, 0);
        break;
      case 'slide_right':
        g.drawImage(out, e * W, 0);
        g.drawImage(inn, (e - 1) * W, 0);
        break;
      case 'wipe':
        g.drawImage(out, 0, 0);
        if (e > 0) g.drawImage(inn, 0, 0, e * W, H, 0, 0, e * W, H);
        break;
      case 'zoom': {
        g.drawImage(inn, 0, 0);
        const s = 1 + e * 0.6;
        g.globalAlpha = 1 - e;
        g.drawImage(out, (W - W * s) / 2, (H - H * s) / 2, W * s, H * s);
        break;
      }
      default:
        g.drawImage(inn, 0, 0);
    }
    g.globalAlpha = 1;
  }

  function copyScene() {
    const s = scratch.getContext('2d');
    s.clearRect(0, 0, scratch.width, scratch.height);
    s.drawImage(scene, 0, 0);
  }

  function applyEffect(g, fx, t, W, H) {
    const local = (t - fx.start) / fx.duration;
    if (local < 0 || local >= 1) return;
    const k = fx.intensity;
    const frame = Math.floor(t * 30);
    switch (fx.type) {
      case 'shake': {
        copyScene();
        const amp = k * H * 0.04;
        const dx = Math.sin(frame * 12.9898) * amp, dy = Math.sin(frame * 78.233) * amp;
        const s = 1 + k * 0.1;
        g.drawImage(scratch, (W - W * s) / 2 + dx, (H - H * s) / 2 + dy, W * s, H * s);
        break;
      }
      case 'zoom_punch': {
        copyScene();
        const inOut = Math.min(1, local * 8, (1 - local) * 8);
        const s = 1 + k * 0.6 * ease(inOut);
        g.drawImage(scratch, fx.x * W * (1 - s), fx.y * H * (1 - s), W * s, H * s);
        break;
      }
      case 'flash':
        g.globalAlpha = k * 2 > 1 ? 1 - local : (1 - local) * k * 2;
        g.fillStyle = '#fff';
        g.fillRect(0, 0, W, H);
        g.globalAlpha = 1;
        break;
      case 'glitch': {
        copyScene();
        for (let i = 0; i < 12; i++) {
          const r = Math.abs(Math.sin((frame + 1) * (i + 1) * 43.758));
          const y = Math.floor(r * H), h = Math.max(2, H * 0.03 * ((i % 3) + 1));
          g.drawImage(scratch, 0, y, W, h, Math.sin(frame * (i + 3)) * k * W * 0.08, y, W, h);
        }
        g.save();
        g.globalCompositeOperation = 'screen';
        g.globalAlpha = k * 0.4;
        g.filter = 'hue-rotate(120deg) saturate(3)';
        g.drawImage(scratch, k * W * 0.012, 0);
        g.restore();
        break;
      }
      case 'filter':
        copyScene();
        g.save();
        g.filter = cssFilter(fx.filters, H);
        g.drawImage(scratch, 0, 0);
        g.restore();
        tint(g, fx.filters, W, H, t);
        break;
      case 'letterbox': {
        const grow = ease(Math.min(1, local * fx.duration * 3));
        const bar = H * (0.06 + k * 0.12) * grow;
        g.fillStyle = '#000';
        g.fillRect(0, 0, W, bar);
        g.fillRect(0, H - bar, W, bar);
        break;
      }
      case 'pixelate': {
        const block = 2 + Math.round(k * H * 0.05);
        const sw = Math.max(1, Math.round(W / block)), sh = Math.max(1, Math.round(H / block));
        const s = scratch.getContext('2d');
        s.clearRect(0, 0, W, H);
        s.drawImage(scene, 0, 0, sw, sh);
        g.imageSmoothingEnabled = false;
        g.drawImage(scratch, 0, 0, sw, sh, 0, 0, W, H);
        g.imageSmoothingEnabled = true;
        break;
      }
    }
  }

  function wrap(g, text, maxWidth) {
    const lines = [];
    for (const para of text.split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (line && g.measureText(next).width > maxWidth) { lines.push(line); line = word; }
        else line = next;
      }
      lines.push(line);
    }
    return lines;
  }

  function drawText(g, item, t, W, H) {
    if (t < item.start || t >= item.end) return;
    const age = t - item.start, left = item.end - t;
    const px = item.size * Math.min(H, W * 1.4);
    g.save();
    g.font = `${item.bold ? '700' : '400'} ${px}px ${FONTS[item.font]}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const lines = wrap(g, item.text, W * 0.9);
    const lh = px * 1.25;
    let y = item.y * H - ((lines.length - 1) * lh) / 2;
    const x = item.x * W;
    let shown = Infinity;
    if (item.animation !== 'none') g.globalAlpha = clamp01(Math.min(age / 0.25, left / 0.25));
    if (item.animation === 'slide_up') y += (1 - ease(age / 0.4)) * px * 1.5;
    if (item.animation === 'pop') {
      const p = clamp01(age / 0.3);
      const s = 1 + Math.sin(p * Math.PI) * 0.15 - (1 - p) * 0.4;
      g.translate(x, item.y * H);
      g.scale(s, s);
      g.translate(-x, -item.y * H);
    }
    if (item.animation === 'typewriter') {
      shown = Math.floor((age / Math.min(2, (item.end - item.start) * 0.6)) * item.text.length);
    }
    for (const full of lines) {
      const line = full.slice(0, Math.max(0, shown));
      shown -= full.length + 1;
      if (line) {
        const w = g.measureText(full).width;
        if (item.background) {
          g.fillStyle = item.background;
          g.fillRect(x - w / 2 - px * 0.3, y - lh / 2, w + px * 0.6, lh);
        }
        if (item.stroke) {
          g.lineWidth = px * 0.16;
          g.lineJoin = 'round';
          g.strokeStyle = item.stroke;
          g.strokeText(line, x, y);
        } else if (!item.background) {
          g.shadowColor = 'rgba(0,0,0,0.7)';
          g.shadowBlur = px * 0.18;
        }
        g.fillStyle = item.color;
        g.fillText(line, x, y);
        g.shadowBlur = 0;
      }
      y += lh;
    }
    g.restore();
  }

  /**
   * frames: Map(segment index -> {image, width, height})
   * images: Map(source id -> ImageBitmap) for overlays
   */
  function render(recipe, plan, t, frames, images) {
    const W = canvas.width, H = canvas.height;
    const g = scene.getContext('2d');
    g.fillStyle = recipe.background;
    g.fillRect(0, 0, W, H);

    const active = activeSegments(plan, t);
    if (active.length) {
      const top = active[active.length - 1];
      const below = active[active.length - 2];
      drawClip(layers[1], recipe, top, frames.get(top.index), t);
      if (below && top.overlap) {
        drawClip(layers[0], recipe, below, frames.get(below.index), t);
        transition(g, top.clip.transition.type, clamp01((t - top.start) / top.overlap), layers[0], layers[1], W, H);
      } else {
        g.drawImage(layers[1], 0, 0);
      }
    }

    if (Object.keys(recipe.filters).length) {
      copyScene();
      g.save();
      g.filter = cssFilter(recipe.filters, H);
      g.drawImage(scratch, 0, 0);
      g.restore();
      tint(g, recipe.filters, W, H, t);
    }
    for (const fx of recipe.effects) applyEffect(g, fx, t, W, H);

    for (const o of recipe.overlays) {
      const img = images.get(o.source);
      if (!img || t < o.start || t >= o.end) continue;
      const w = o.width * W, h = (w * img.height) / img.width;
      g.globalAlpha = o.opacity;
      g.drawImage(img, o.x * W - w / 2, o.y * H - h / 2, w, h);
      g.globalAlpha = 1;
    }
    for (const item of recipe.texts) drawText(g, item, t, W, H);

    let dark = 0;
    if (recipe.fadeIn && t < recipe.fadeIn) dark = 1 - t / recipe.fadeIn;
    if (recipe.fadeOut && t > plan.duration - recipe.fadeOut) {
      dark = Math.max(dark, (t - (plan.duration - recipe.fadeOut)) / recipe.fadeOut);
    }
    if (dark) {
      g.fillStyle = `rgba(0,0,0,${clamp01(dark)})`;
      g.fillRect(0, 0, W, H);
    }
    ctx.drawImage(scene, 0, 0);
  }

  return { resize, render };
}
