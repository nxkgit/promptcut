// Frame-accurate export with WebCodecs (via Mediabunny). Nothing is uploaded.
import * as MB from 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/+esm';
import { layout, sourceTime, activeSegments, outputSize } from './recipe.js';
import { createRenderer } from './render.js';
import { mixAudio } from './audio.js';

async function pickFormat(width, height) {
  for (const format of [new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), new MB.WebMOutputFormat()]) {
    const video = await MB.getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), { width, height });
    const audio = await MB.getFirstEncodableAudioCodec(format.getSupportedAudioCodecs(), { numberOfChannels: 2, sampleRate: 48000 });
    if (video && audio) return { format, video, audio };
  }
  throw new Error('This browser cannot encode video. Use a recent Chrome or Edge.');
}

export async function exportVideo(recipe, sources, { onProgress = () => {}, signal } = {}) {
  const plan = layout(recipe);
  const { width, height } = outputSize(recipe, sources);
  const canvas = document.createElement('canvas');
  const renderer = createRenderer(canvas);
  renderer.resize(width, height);

  const byId = new Map(sources.map((s) => [s.id, s]));
  const images = new Map(sources.filter((s) => s.bitmap).map((s) => [s.id, s.bitmap]));
  const frameCount = Math.max(1, Math.round(plan.duration * recipe.fps));
  const timeOf = (i) => i / recipe.fps;

  // One decoder per clip, fed with exactly the timestamps that clip needs.
  const inputs = [];
  const streams = new Map();
  for (const seg of plan.segments) {
    const src = byId.get(seg.clip.source);
    if (src.kind !== 'video') continue;
    const times = [];
    for (let i = 0; i < frameCount; i++) {
      const t = timeOf(i);
      if (t >= seg.start && t < seg.end) times.push(sourceTime(seg, t));
    }
    const input = new MB.Input({ source: new MB.BlobSource(src.file), formats: MB.ALL_FORMATS });
    inputs.push(input);
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error(`This browser cannot decode ${src.name}.`);
    const offset = await track.getFirstTimestamp();
    const sink = new MB.CanvasSink(track);
    streams.set(seg.index, { iterator: sink.canvasesAtTimestamps(times.map((t) => t + offset)), last: null });
  }

  const { format, video, audio } = await pickFormat(width, height);
  const target = new MB.BufferTarget();
  const output = new MB.Output({ format, target });
  const videoSource = new MB.CanvasSource(canvas, { codec: video, bitrate: MB.QUALITY_HIGH });
  const audioSource = new MB.AudioBufferSource({ codec: audio, bitrate: 160000 });
  output.addVideoTrack(videoSource, { frameRate: recipe.fps });
  output.addAudioTrack(audioSource);

  try {
    await output.start();
    await audioSource.add(await mixAudio(recipe, plan, sources));
    audioSource.close();

    for (let i = 0; i < frameCount; i++) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      const t = timeOf(i);
      const frames = new Map();
      for (const seg of activeSegments(plan, t)) {
        const src = byId.get(seg.clip.source);
        if (src.kind === 'image') {
          frames.set(seg.index, { image: src.bitmap, width: src.width, height: src.height });
          continue;
        }
        const stream = streams.get(seg.index);
        const { value } = await stream.iterator.next();
        if (value) stream.last = value.canvas;
        if (stream.last) frames.set(seg.index, { image: stream.last, width: stream.last.width, height: stream.last.height });
      }
      renderer.render(recipe, plan, t, frames, images);
      await videoSource.add(t, 1 / recipe.fps);
      if (i % 10 === 0) onProgress(i / frameCount);
    }
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    for (const s of streams.values()) await s.iterator.return?.();
    for (const input of inputs) input.dispose?.();
  }
  onProgress(1);
  return { blob: new Blob([target.buffer], { type: format.mimeType }), extension: format.fileExtension, width, height };
}
