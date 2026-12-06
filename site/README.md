# Website

The app's marketing site: one long page in the shape of a design studio's, not a software
landing page. It opens as black-and-white ink and bone, with a colour editor window on the hero — a real
GoPro frame in the viewer, a four-track timeline and the three colour wheels. Section 01 —
**Add colour** — is the deep dive: the same kind of frame split flat against graded, with the
wheels and sliders live beside it. Every splash of colour after that is a frame from
action-camera footage. Plain HTML, CSS and a little JavaScript; no packages.

The page: a monochrome hero with a colour editor window and outline ticker, the interactive
grade, a full-bleed colour statement, the editor on one timeline, cameras, the data and gauge
looks, export frames, pricing (free and Pro), questions and a colour download card.

- `site.config.json`: the app's name, tagline, prices, launch month, shop link and repo.
  **To rename the app or change a price, edit this file only.** Every `{{key}}` in
  `src/index.html` comes from it.
- `buyUrl`: empty until the shop (Paddle) is open. While empty, the Pro card says when Pro goes on
  sale and points to the free trial; once set, it shows a Buy Pro button.
- `src/`: the page (`index.html`), styles, scripts and pictures (`img/`).
  - `ride-colour.webp` and `ride-flat.webp` are the same frame, graded and flat. It is a real
    reframe of `fixtures/max2/GS010004.360` (a chest-mounted GoPro MAX ride), projected from
    the .360 file and graded for the page; `ride-vertical.webp` is the same moment reframed
    for 9:16. The other photos
    (surf, moto, forest rider) are still Unsplash placeholders — swap in real footage before
    launch, and keep the frame's own colour as the accent.
  - `app-editor.webp` is a screenshot from the app (the latest
    `selftest-out/editor-clip1-start.png`, resized and saved as WebP).
  - The hero editor window is a clean HTML/CSS mockup, not a bitmap screenshot: the viewer,
    media rail, colour panel, sliders and timeline are all drawn by the page, so it stays crisp
    and its colours can follow the site. Swap in a real screenshot of the app if you prefer.
  - `main.js`: download links, the nav, and the colour section — the before/after slider,
    the three wheels, the sliders, the look chips and Reset. The wheels and sliders change
    the graded frame live with CSS filters and a blend layer, so the section demonstrates
    the app instead of only describing it. It respects `prefers-reduced-motion`.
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

The ride frames are the user's own footage. The surf, moto and forest photos are placeholders from
Unsplash (free to use under the Unsplash licence). The gauges and the tracking box on the forest
photo are drawn by the page (`.g-*` and `.track` in `styles.css`), not baked into the photo. The
colour section's flat and graded frames are two exports of one frame, so the slider compares the
same moment.

## Editing the preview

`node site/build.mjs --preview` also writes `dist-preview/content.html` (the page's content) and a
`preview.html` that loads it, with a page editor (`site/editor/`). Published as the claude.ai
preview artifact with the `artifact`, `assets` and `user` capabilities, anyone who can edit the
artifact gets an **Edit page** button: change text and links, replace photos, drag gauges, move,
copy or delete blocks, set the accent colour, then Save (it rewrites `content.html` there).

To bring those edits into the real site, read `content.html` (and any uploaded photos, served at
`/_blob/<id>`) from the artifact and copy them into `src/index.html` and `src/img/`, putting the
`{{name}}`-style placeholders back.

The preview editor's colour wheels are the page's own; use the app's colour panel for the real
controls. The preview is a design surface, not a second editor.
