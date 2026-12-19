# PromptCut

A lightweight video editor you drive by describing the edit. Runs entirely in the browser.

**Use it:** https://nxkgit.github.io/promptcut/

## How it works

1. Drop in videos, images or music (or try the sample clip).
2. Describe the edit, as precisely as you like. Give times, wording, colours, positions.
3. Claude writes an *edit recipe* (JSON), looking at still frames when it needs to.
4. Preview it, ask for changes, undo, then export an MP4.

Two ways to run the agent:

- **With an Anthropic API key** (Settings): one click. Usage is billed to your key.
- **Without one:** press *Copy prompt for Claude*, paste into any Claude chat, paste the reply into *Edit recipe*, press *Apply*.

## Effects

Trim, cut, reorder, join, silence removal, speed, freeze frame, 16:9 / 9:16 / 1:1 / 4:5 reframing,
animated zoom, rotate and flip, crossfade / fade / slide / wipe / zoom transitions, colour adjustments,
vignette, grain, blur, shake, flash, zoom punch, glitch, letterbox, pixelate, animated titles and
captions, image overlays, background music with ducking, volume and fades.

## Limits

- No AI image or video generation, speech-to-text, object tracking or background removal.
  Captions need you to give the words and times.
- The agent sees still frames and silence timings, not motion or speech.
- Changing speed also changes pitch.
- Use a recent Chrome or Edge. Other browsers may not export, and Safari ignores colour filters.
- Long or 4K footage is held in memory; this is built for short and medium clips.

## Privacy

Video is processed on your computer. When you use the agent, your request, file names, silence
timings and (optionally) still frames are sent to Anthropic. A remembered API key is stored
unencrypted in this browser and is readable by other pages on the same domain.

## Develop

No build step.

    python -m http.server 8000
    node --test

Libraries, loaded from CDNs at pinned versions: [Mediabunny](https://mediabunny.dev) and the
[Anthropic SDK](https://github.com/anthropics/anthropic-sdk-typescript).
