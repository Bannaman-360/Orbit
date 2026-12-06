# Website

The app's marketing site: one long page in the shape of a modern action-cam editor's site — a
type-led hero on a blueprint grid, a dark band with the real editor, then cameras, workflow, 360
reframing, gauge looks, export frames, pricing (free and Pro), questions and a dark download card.
Plain HTML, CSS and a little JavaScript; no packages.

- `site.config.json`: the app's name, tagline, prices, launch month, shop link and repo.
  **To rename the app or change a price, edit this file only.** Every `{{key}}` in
  `src/index.html` comes from it.
- `buyUrl`: empty until the shop (Paddle) is open. While empty, the Pro card says when Pro goes on
  sale and points to the free trial; once set, it shows a Buy Pro button.
- `src/`: the page (`index.html`), styles, scripts and pictures (`img/`). `app-editor.webp` is a
  screenshot from the app (the latest `selftest-out/editor-clip1-start.png`, resized and saved as
  WebP); the photos are Unsplash placeholders. `main.js` also swaps the hero's ride word and the
  readout under it every few seconds, unless the visitor prefers less motion.
- Download buttons link straight to the newest installers on GitHub Releases. The build bakes the
  links in, and the page checks for a newer release when it loads. A platform whose file hasn't
  been uploaded yet keeps the previous release's link.

## Build and look at it

```
node site/build.mjs            # writes site/dist
cd site/dist && python3 -m http.server 8000   # then open http://localhost:8000
```

`node site/build.mjs --preview` also writes `site/dist-preview/preview.html`, a one-file copy.
Without GitHub access the build still works; download buttons then open the releases page
(or set `SITE_RELEASES_JSON` to a saved copy of the release list).

## Publishing

`.github/workflows/site.yml` builds the site on every change and publishes it to GitHub Pages from
`main` once the repository variable `PUBLISH_SITE` is `true` and Pages is set to GitHub Actions.
It then lives at https://bannaman-360.github.io/Orbit/ until a domain is added
(Settings → Pages → Custom domain, and update `siteUrl` in `site.config.json`).

## Pictures

The photos in `src/img/` are placeholders for the demo, from Unsplash (free to use under the
Unsplash licence). The gauges and the tracking box on them are drawn by the page (`.g-*` and
`.track` in `styles.css`), not baked into the photos. Swap in real footage from the app before launch.

## Editing the preview

`node site/build.mjs --preview` also writes `dist-preview/content.html` (the page's content) and a
`preview.html` that loads it, with a page editor (`site/editor/`). Published as the claude.ai
preview artifact with the `artifact`, `assets` and `user` capabilities, anyone who can edit the
artifact gets an **Edit page** button: change text and links, replace photos, drag gauges, move,
copy or delete blocks, set the accent colour, then Save (it rewrites `content.html` there).

To bring those edits into the real site, read `content.html` (and any uploaded photos, served at
`/_blob/<id>`) from the artifact and copy them into `src/index.html` and `src/img/`, putting the
`{{name}}`-style placeholders back.
