// Loading files into "sources", analysing their audio, and grabbing still frames.

export const RATE = 48000;
export const LEVEL_STEP = 0.1;

let decodeContext;

async function decodeAudio(file) {
  decodeContext ||= new OfflineAudioContext(2, 1, RATE);
  try {
    return await decodeContext.decodeAudioData(await file.arrayBuffer());
  } catch {
    return null; // no audio track, or a codec this browser cannot decode
  }
}

export function analyse(buffer) {
  const data = buffer.getChannelData(0);
  const size = Math.round(buffer.sampleRate * LEVEL_STEP);
  const levels = [];
  for (let i = 0; i < data.length; i += size) {
    let sum = 0;
    const end = Math.min(data.length, i + size);
    for (let j = i; j < end; j++) sum += data[j] * data[j];
    levels.push(Math.sqrt(sum / (end - i)));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.95)] || 0;
  const threshold = Math.max(0.004, loud * 0.08);
  const silences = [];
  let from = null;
  levels.concat(Infinity).forEach((v, i) => {
    if (v < threshold) from ??= i;
    else if (from !== null) {
      const a = from * LEVEL_STEP, b = Math.min(buffer.duration, i * LEVEL_STEP);
      if (b - a >= 0.4) silences.push([+a.toFixed(2), +b.toFixed(2)]);
      from = null;
    }
  });
  return { levels, threshold, silences };
}

function once(el, event) {
  return new Promise((resolve, reject) => {
    const done = () => { el.removeEventListener(event, done); el.removeEventListener('error', fail); resolve(); };
    const fail = () => { el.removeEventListener(event, done); el.removeEventListener('error', fail); reject(new Error('This browser cannot play that file.')); };
    el.addEventListener(event, done);
    el.addEventListener('error', fail);
  });
}

export function makeVideo(url) {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  return v;
}

export async function seek(video, time) {
  if (video.readyState < 1) await once(video, 'loadedmetadata');
  const t = Math.max(0, Math.min(time, (video.duration || time + 1) - 0.001));
  if (Math.abs(video.currentTime - t) < 0.001 && video.readyState >= 2 && !video.seeking) return;
  const done = once(video, 'seeked');
  video.currentTime = t;
  await done;
}

export async function loadSource(file, id) {
  const url = URL.createObjectURL(file);
  const source = { id, name: file.name, file, url, width: 0, height: 0, duration: 0, hasAudio: false, silences: [] };

  if (file.type.startsWith('image/')) {
    source.kind = 'image';
    source.bitmap = await createImageBitmap(file);
    source.width = source.bitmap.width;
    source.height = source.bitmap.height;
    source.duration = 3;
    return source;
  }

  if (file.type.startsWith('audio/')) {
    source.kind = 'audio';
  } else {
    source.kind = 'video';
    const video = makeVideo(url);
    await once(video, 'loadedmetadata');
    // Recorded webm files can report Infinity until seeked to the end.
    if (!Number.isFinite(video.duration)) {
      video.currentTime = 1e7;
      await once(video, 'seeked');
    }
    source.width = video.videoWidth;
    source.height = video.videoHeight;
    source.duration = video.duration;
    source.probe = video;
  }

  const buffer = await decodeAudio(file);
  if (buffer) {
    source.audio = buffer;
    source.hasAudio = true;
    Object.assign(source, analyse(buffer));
    if (source.kind === 'audio') source.duration = buffer.duration;
  } else if (source.kind === 'audio') {
    throw new Error(`Could not read the audio in ${file.name}.`);
  }
  return source;
}

/** A JPEG still (base64, no data: prefix) for the agent to look at. */
export async function grabFrame(source, time, maxSide = 512) {
  let image = source.bitmap;
  if (source.kind === 'video') {
    await seek(source.probe, time);
    image = source.probe;
  }
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(source.width * scale));
  c.height = Math.max(1, Math.round(source.height * scale));
  c.getContext('2d').drawImage(image, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.7).split(',')[1];
}
