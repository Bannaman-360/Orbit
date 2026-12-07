# Website

> **This is the marketing website, not the desktop app.** Website agents: read [`AGENTS.md`](AGENTS.md) first and stay in `site/`. The app lives in `apps/desktop/`; don't run its self-tests for a site change.

The app's marketing site, framed as a project open in Orbit. An app toolbar runs along the top
(segmented chapter tabs, 16:9 / Beta pills, a blue Download button); a project timeline runs
along the bottom (chapter clips, a red playhead, a timecode and a Play button that runs the
page). The content lives in dark Orbit-style panels between the two. The hero puts the supplied
app screenshot in the centre at 1.5× its earlier size, complete in its window, with the headline
and copy over its left and the Matterhorn behind.

The sections are full-bleed, with no divider lines; the app toolbar and the timeline are the only
chrome. The hero starts with the app centred at 1.5× its earlier size, behind the headline. As
you scroll, the app grows from its centre until it covers the whole viewport, holds for a beat,
then the full app slides up and the next section takes over. The site toolbar and timeline sit out that takeover and come back with
the next section; the Matterhorn and headline fade behind the app. The statement and download
photos reveal from a clip and drift more strongly; section headings rise further as they come in.
The timeline has an Intro clip for the hero takeover, then the eight chapters; the playhead moves
across the lit clip as that section scrolls, so the red head and the highlighted clip always agree.
The colour section's split frame opens from flat to graded as it comes into view, until someone
drags it.
Everything respects `prefers-reduced-motion`.

The page: a hero panel (Matterhorn, headline, real editor screenshot), the interactive colour
grade, a full-bleed colour statement, the editor timeline, cameras, data and gauge looks,
export frames, pricing (free and Pro), questions and a colour download panel. Plain HTML, CSS
and a little JavaScript; no packages.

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
  - `app-editor.webp` is the full editor screenshot used in the edit section.
  - `matterhorn.webp` is the black-and-white mountain from
    `/Users/luca/Documents/matterhornblackandwhite`, converted to WebP and used behind the hero.
    Swap it for a licensed frame before launch if that reference is not ours.
  - `app-hero.webp` is the supplied app screenshot, cropped only to the app window at its native
    2354 × 1478. It is shown complete in the hero, toolbar and timeline included, with no crop or
    fade. `app-editor.webp` is the separate full-screen editor screenshot in the edit section.
  - `main.js`: download links, the mobile menu, the chapter timeline (active clip, playhead,
    timecode and Play), the hero's app takeover, and the colour section — the before/after slider, the three wheels,
    the sliders, the look chips and Reset. The wheels and sliders change the graded frame
    live with CSS filters and a blend layer; the split also opens with scroll until it is
    touched. It respects `prefers-reduced-motion`.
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
