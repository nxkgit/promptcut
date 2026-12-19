import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, layout, sourceTime, outputSize } from '../js/recipe.js';

const sources = [{ id: 1, kind: 'video', duration: 10, width: 1920, height: 1080, hasAudio: true }];

test('speed and transitions set the output length', () => {
  const { recipe, errors } = normalize({ clips: [
    { source: 1, start: 0, end: 4 },
    { source: 1, start: 4, end: 10, speed: 2, transition: { type: 'crossfade', duration: 1 } },
  ] }, sources);
  assert.deepEqual(errors, []);
  const plan = layout(recipe);
  assert.equal(plan.duration, 6);
  assert.equal(sourceTime(plan.segments[1], 4), 6);
});

test('out-of-range values are clamped', () => {
  const { recipe } = normalize({ clips: [{ source: 1, start: -5, end: 99, speed: 100 }] }, sources);
  assert.equal(recipe.clips[0].start, 0);
  assert.equal(recipe.clips[0].end, 10);
  assert.equal(recipe.clips[0].speed, 4);
});

test('unknown sources and empty edits are reported', () => {
  assert.equal(normalize({ clips: [{ source: 7 }] }, sources).errors.length, 2);
  assert.equal(normalize(null, sources).recipe, null);
});

test('vertical output is even-sized', () => {
  const { recipe } = normalize({ aspect: '9:16', resolution: 1080, clips: [{ source: 1 }] }, sources);
  assert.deepEqual(outputSize(recipe, sources), { width: 1080, height: 1920 });
});
