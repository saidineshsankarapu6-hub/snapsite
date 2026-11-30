# Snapsite — mobile-first AI web builder

Describe a website → see it live → tweak it with AI → deploy to **your own** GitHub.
100% static frontend, everything stored on your device. **No backend, no running cost.**

This is **Option A** (AI-first): generate with AI *or* paste your own code, preview in a
sandbox, edit by asking the AI, and publish. The drag-and-drop visual builder (Option B)
can be added later without changing anything here.

---

## What it does

| Feature | How |
|---|---|
| **Generate a site** | Describe it → AI writes HTML/CSS/JS (your own free API key) |
| **Bring your own code** | Paste into any file, or **Import ZIP** |
| **Live preview** | Sandboxed `<iframe>` + console panel (mobile/tablet/desktop) |
| **AI edits** | "make the header blue" → AI returns updated code → Apply |
| **2 AI providers w/ auto-failover** | Groq + Gemini; if one hits its limit, the other takes over automatically |
| **Deploy** | Pushes to **your** GitHub + enables GitHub Pages → live URL |
| **Offline** | Installable PWA; saved projects open offline |
| **Storage** | IndexedDB on your device (export ZIP to back up) |

### Zero cost model
- **AI** = *your* free Groq/Gemini key (BYOK) → you pay nothing, users bring their own.
- **Deploy** = each user's site goes to *their* GitHub free tier → unlimited users, $0 to you.
- **Hosting the app itself** = free static hosting (Cloudflare Pages / Vercel / GitHub Pages).

---

## Run locally

Use the included Node server — it serves the app **and** runs the Vercel one-click
deploy function:

```bash
node server.mjs
```

Then open <http://localhost:8080>. (Set a different port with `PORT=8090 node server.mjs`.)

> A plain static server (`python -m http.server`) also works for everything **except**
> the Vercel one-click deploy, which needs the `/api/deploy/vercel` function. Use
> `node server.mjs` to get the full app.

---

## Deploy the app to Cloudflare Pages (free)

1. Push this folder to a GitHub repo.
2. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git**.
3. Pick the repo. Build settings:
   - **Framework preset:** None
   - **Build command:** *(leave blank)*
   - **Build output directory:** `/`
4. **Save and Deploy.** Done — you get a free `*.pages.dev` URL.

Works the same on **Vercel** (Framework preset: *Other*, output dir: root) or
**GitHub Pages** (serve from the repo root).

---

## Using the AI (free keys)

Open **⋯ → AI & app settings** and paste one or both keys:

- **Groq** — <https://console.groq.com/keys> (fast, generous free tier)
- **Gemini** — <https://aistudio.google.com/apikey> (Google account, free tier)

Pick a **primary**; the app auto-falls back to the other on a rate limit or error.
Keys are stored **only on your device** (session-only by default) and are sent **only**
to the provider you chose — never to us.

> Rough free-tier capacity: ~150–400 sites/edits **per day per key**, and it resets daily.
> The app never promises "unlimited" — if a provider returns a quota error, it fails over
> or asks you to switch.

---

## Deploying a built site (to the user's GitHub)

Open the **Deploy** tab:

1. Create a GitHub **fine-grained token**:
   <https://github.com/settings/tokens?type=beta>
   → Repository access **All**, permissions **Contents + Pages + Administration = Read/Write**.
2. Paste it (stored on-device only).
3. Enter a repo name → **Publish**.

The app creates the repo in *your* account, pushes the files in one commit, enables
**GitHub Pages**, and shows the live `https://<you>.github.io/<repo>/` URL.
(First build can take ~1 minute.)

### Later: one-click "Connect GitHub / Vercel" (OAuth)
Token entry can be replaced with a **Connect** button using OAuth. That needs **one small
serverless function** (≈30 lines) just for the OAuth token exchange — it runs free on
Cloudflare Pages Functions or Vercel Functions. The push + publish code in
[`js/deploy.js`](js/deploy.js) stays the same; only the "get a token" step changes.

---

## Security notes (honest limitations)

- User/AI-generated code runs in a `sandbox="allow-scripts"` iframe with a **null origin** —
  it cannot read this app's storage, your keys, or the main page.
- Projects live in **IndexedDB on your device**. Clearing browser data **deletes them**.
  The app asks the browser to persist storage, but can't guarantee it — **export a ZIP** to
  keep a durable copy. Nothing is "permanently saved" in the cloud.
- API keys and GitHub tokens are stored client-side only. Session-storage (default) clears
  when the tab closes; the "remember" option uses local-storage, which is less secure on a
  shared device.

---

## File map

```
index.html              app shell (dashboard + workspace)
css/styles.css          mobile-first themeable styles
js/app.js               controller: nav, dashboard, AI panel, deploy, settings
js/db.js                IndexedDB wrapper
js/store.js             project model + state + autosave + preview doc builder
js/ai.js                BYOK providers (Groq/Gemini/OpenRouter) + auto-failover
js/editor.js            lightweight code editor (files, tabs, mobile keybar)
js/preview.js           sandboxed iframe + console bridge
js/zipio.js             JSZip import/export (lazy-loaded)
js/deploy.js            GitHub push (Git Data API) + GitHub Pages
js/ui.js                toasts, dialogs, helpers
sw.js                   service worker (offline shell + CDN cache)
manifest.webmanifest    PWA manifest
icons/                  app icons
_headers                Cloudflare Pages headers
```
