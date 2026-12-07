# Website agent guide

`site/` is the Orbit **marketing website**. It is a static HTML/CSS/JS site. It is **not** the
desktop app and is **not** bundled into the installer. The app lives in `apps/desktop/` and
`packages/`; if the task is about the app, stop and use the root `CLAUDE.md` instead.

## Work only here

- `site/src/index.html`, `site/src/styles.css`, `site/src/main.js`
- `site/src/img/` — the screenshots, frames and logo
- `site/site.config.json` — name, prices, release download links
- `site/build.mjs`, `site/site.config.json`, `site/README.md`, this file

Do not edit `apps/`, `packages/`, `scripts/`, `fixtures/`, `docs/` or the root `CLAUDE.md` for a
website task. Do not run `scripts/check.sh`, `scripts/selftest.sh`, `scripts/regress.sh` or any
Electron self-test for a website change. Those cover the app, not this site.

## Use the clean website worktree

Use the dedicated website worktree when one exists (a **sparse checkout of `site/` only**, for
example `/Applications/orbit-website` or `.worktrees/website`). It is on the `website` branch,
based on `origin/main`, and contains no app code to confuse the task.

If it is missing, create one from the repo root:

```sh
git fetch origin
git worktree add --no-checkout /Applications/orbit-website -b website origin/main
git -C /Applications/orbit-website sparse-checkout init --cone
git -C /Applications/orbit-website sparse-checkout set site
git -C /Applications/orbit-website checkout
```

Or use `.worktrees/website` instead of `/Applications/orbit-website` if that path is not
available. Commit only `site/`. Push the `website` branch and open a PR to `main`, or merge when
the user asks; never sweep unrelated app changes into a website commit.

## Build and preview

Node only; there are no packages to install.

```sh
node site/build.mjs            # writes site/dist
node site/build.mjs --preview  # writes site/dist-preview/preview.html and content.html
```

`site/dist/` and `site/dist-preview/` are generated and ignored. To look at the built site:

```sh
cd site/dist && python3 -m http.server 8766
```

The main checkout's preview is normally at `http://127.0.0.1:8765/`. The site is static; there
is no app build step, no Electron launch and no self-test.

## What the site is

- The app shell: a fixed toolbar at the top, a chapter timeline at the bottom, and full-bleed
  editorial sections between them.
- The hero: the supplied app screenshot at 1.5×, centred, behind the headline. On scroll it
  grows from its centre to fill the viewport, holds, then slides away; the site chrome hides
  during that takeover and returns with the next section.
- The rest: the colour grade, the colour statement, the editor timeline, cameras/data, pricing,
  FAQ and download. The section list and the exact behaviour are in `site/README.md`.
- `site/site.config.json` holds the name, price and the release download links the build bakes in.
- Deployment is `.github/workflows/site.yml`; the app's `installers.yml` is not the website.
- Assets: `app-hero.webp` is the user's supplied editor screenshot; `matterhorn.webp` comes from
  the user's local reference. Do not replace either without checking the licensing note in
  `site/README.md`.

## Check your work

1. `node site/build.mjs` finishes without errors.
2. Open the preview at 1440, 1366, 1024 and 390 px wide.
3. Check the hero takeover: at the top the app is centred at 1.5×; scrolling grows it to the
   viewport; the site toolbar/timeline return with the next section.
4. Check the colour split, the mobile menu and the download links.
5. If available, run axe on desktop and mobile; the site was last at 0 violations.

Keep `prefers-reduced-motion` working: the takeover is desktop-only and is skipped when reduced
motion is on. Mobile keeps the simple hero.
