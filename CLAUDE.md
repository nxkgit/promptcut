# PromptCut

Static site, no build step, served by GitHub Pages from `main` (repo root). Anything merged to `main` goes live.

- `js/recipe.js`: the recipe format (pure, unit tested). A new feature starts here and in the system prompt in `js/agent.js`.
- `js/render.js`: draws a frame; preview and export share it. `js/audio.js`: the soundtrack.
- `js/app.js`: UI and preview. `js/export.js`: MP4/WebM export. `js/media.js`: file loading and analysis.

Test: `node --test`, then serve locally and export the sample clip in Chrome.

Never commit API keys. Keep the Content-Security-Policy in `index.html` in step with any new external host.
