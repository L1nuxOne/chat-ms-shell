
# Chat Max-Smooth Shell

An Electron wrapper for ChatGPT that reduces UI lag in very long chats by:
- Throttling `EventSource` **message events** to the page (~30 Hz)
- Optional **hide-while-streaming** (read in a smooth overlay)
- **Keep hidden after stream** & **progressive reveal**
- **Trim** older turns (keep last N visible)

> Works with your normal ChatGPT login. No API key needed. No traffic MITM.

## Quick start

```bash
npm install
npm start
```

## Controls (bottom-right panel)
- **Overlay**: show a lightweight live view while the model writes
- **Hide while streaming**: hide the official transcript during generation
- **Keep hidden after**: keep it hidden after `[DONE]` (you can **Reveal now** progressively)
- **N**: visible/snapshot size; the script trims to last N turns automatically
- **Reveal now**: reveal official transcript using `content-visibility` to avoid a reflow spike

## Testing

```bash
npm run test
# or
npx playwright test --project=electron
```

## Troubleshooting

- **Panel not visible**: open DevTools and search for `[cms]` logs in the Console. You should see `[cms] start` and `[cms] panel mounted`.
- **Reset settings**: run `localStorage.removeItem('cms:settings')` in DevTools Console, then reload.
- **Throttle control**: lower values (e.g., 10 Hz) reduce event pressure for smoother UIs but can feel less responsive; higher values (e.g., 60 Hz) increase responsiveness at the cost of more work.
- **Electron stuck in run-as-node**: clear the environment flag in PowerShell: `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`

## One-shot repo push to GitHub (requires GitHub CLI)

```bash
bash bootstrap.sh L1nuxone chat-ms-shell
```
