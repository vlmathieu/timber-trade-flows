# Valorisation plan

Where this map goes, and what has to be produced for each destination.

**Canonical URL — `https://vlmathieu.github.io/timber-trade-flows/`**

Every channel points at that one URL. Never copy the app into another repository: a copy
goes stale the moment the data is refreshed, and there is then no single thing to fix.
The personal site, the lecture deck and any social post all reference the same deployment.

Deliberately **out of scope**: the paper repository (`trade_network_analysis`). The map is
a communication artefact, not part of the reproducible workflow, and mixing them muddies
the compendium a reviewer opens.

---

## Three artefacts cover three channels

| Artefact | Format | Spec | Consumed by |
|---|---|---|---|
| Live app | static HTML on GitHub Pages | the canonical URL | site iframe, lecture slide |
| Poster | PNG | 1600×900, full world | README, site project card, OG image, link card |
| Tight crop | PNG | from the same capture | lecture slide, article illustration |
| Social video | MP4 (H.264), no audio | 720p or 1080×1080, 30–60 s | social post, offline-lecture fallback |

That is the whole production list. **No GIF anywhere** — see the note at the end.

The poster exists: `images/poster.png`, embedded at the top of `README.md`. The tight crop
and the video do not.

One image serves four destinations, because the four agree. README and the al-folio card
both want the whole world at a glance; the OG and GitHub-social crops are centre crops of
that same frame. The only constraint this imposes is a **safe zone**: on 1600×900, an OG
card (1.91:1) takes 31 px off the top and bottom and a GitHub social preview (2:1) takes
50 px, so nothing that matters may live in those bands. The MapLibre/CARTO attribution
does, which is why the credit is repeated in prose wherever a cropped copy is used.

### Recapturing it

```zsh
node scripts/poster.mjs
```

Needs Chrome and macOS `sips`; no other dependency. Overridable:

```zsh
node scripts/poster.mjs '?product=05&year=2018&focus=world&dotunit=500000&ui=0' images/sawnwood.png
POSTER_WAIT=22000 node scripts/poster.mjs      # a different frame of the same swarm
```

Settled while producing it, and each choice is in the script's comments: **2021** because
a dense year makes a better picture and 2022 — the collapse — makes a sparse one, so the
collapse belongs in a deep link instead; **`?dotunit=500000`** (twice the default density)
because a still has no motion to carry the eye and needs the swarm to do it; **`?ui=0`**
because al-folio and the link cards render their own title and the chrome would only fall
in the cropped band; **`?focus=world`** because focus mode dims everything unselected,
which turns to mush at thumbnail size.

The capture is **not deterministic** — dot positions come from `performance.now()`, so
every run yields a different frame of the same steady state. That is fine: a poster is
chosen, not computed. Run it again if you dislike the frame.

**The trap, if you ever rewrite this:** `chrome --headless --screenshot` needs
`--virtual-time-budget` for the animation to advance at all, and under virtual time
MapLibre never paints its tiles. You get dots on a pure black rectangle — a plausible
image with no continents in it. Driving Chrome over the DevTools protocol and waiting real
seconds is the entire reason `poster.mjs` exists.

Kept as PNG at 987 KB rather than a 385 KB JPEG: this is a dark image built from additive
blending, the exact case where JPEG bands — the same reason there is no GIF here.

---

## Personal website (al-folio)

Repo: `vlmathieu.github.io` (Jekyll, al-folio theme, GitHub Pages).

**Format: a live iframe.** This is the only channel where interactivity survives, so use it.

Add `_projects/timber-trade-flows.md` with a full-width iframe to the canonical URL.
Precedent already in that repo: `assets/html/relativity.html` is embedded the same way.

The critical detail that makes this painless: `vlmathieu.github.io/timber-trade-flows/` is
the **same origin** as the site itself — project pages on a user account share the user
site's origin. No cross-origin friction, and no reason to duplicate the payload into
`assets/`.

Two things the project page needs beyond the iframe:

- `img:` in the frontmatter — al-folio project cards require a thumbnail. That is the PNG.
- `description:` — al-folio turns frontmatter into OpenGraph tags, which is what social
  link cards read. Written once, it serves both.

Worth pairing with a `_posts/` entry: prose explaining what the map shows, with the map
embedded. **That** is the thing to link from social — a bare app with no framing gets
glanced at; an explanation with a live map in it gets read.

---

## Social (Bluesky)

Bluesky renders neither iframes nor arbitrary HTML. Two mechanisms exist, and using both
in one post is the right move:

1. **Native video upload** — plays inline in the feed. This is what actually stops a
   scroll. MP4, H.264, no audio, 30–60 s. Square (1080×1080) buys more vertical feed space
   than 16:9; 720p landscape is fine if the map's aspect matters more.
2. **Link card** — generated from the linked page's `og:image` / `og:title` /
   `og:description`. Link the *blog post*, not the bare app, so the card has something to
   say.

**Do not upload a GIF.** Bluesky transcodes uploaded GIFs to video anyway, and rejects
large ones — you get worse quality than the MP4 for more effort.

---

## Lecture (reveal.js)

Target: `_teachings/2AD1N-FILIÈRE-BOIS-2025-2026.md` in the personal site, week 2 —
*"Commerce international du bois — Introduction"*. Currently a single PDF; the
`schedule[].materials[]` array takes a second entry alongside it.

The map was built for this from the start — the CSS comments call out reveal.js iframe
embedding, the chrome sheds controls as the frame narrows, and `?ui=0` strips it entirely.

Full-bleed interactive slide:

```html
<section data-background-iframe="https://vlmathieu.github.io/timber-trade-flows/?product=01&ui=0"
         data-background-interactive>
```

Producer: **Quarto `revealjs`** — already in use for the manuscript, and it supports
`background-iframe` directly.

### The offline problem — the one real risk

A lecture room with no wifi kills the remote iframe **and** the unpkg CDN fallback the page
uses for MapLibre and deck.gl. The map goes blank in front of an audience.

Two defences, both already available:

- **`vendor/` is committed** (2.0 MB — MapLibre 4.7.1 and deck.gl 9.0.35). The page loads
  its libraries from `file://` with no network at all, and no step has to be remembered
  before the lecture. Pair it with `?basemap=plain` for a genuinely zero-request page: the
  CARTO tiles are the one thing `vendor/` does not cover.
- **Keep the MP4 as fallback**, on a `data-background-video` slide, for a machine you
  cannot control.

For an offline deck: clone the repo next to the deck and point the iframe at a relative
path instead of the canonical URL.

### Useful URL parameters for slides

`?product=01|05|07` · `?ui=0` (hide all chrome) · `?focus=<region>` · `?year=YYYY` ·
`?autoplay=1`. Full list in `README.md`.

---

## Deferred, worth doing

**Deep links that address a claim.** ✅ Confirmed — the three parameters compose in any
order, so a slide or a post can open *directly* on Russia's 2022 roundwood collapse:

```text
https://vlmathieu.github.io/timber-trade-flows/?product=01&year=2022&focus=europe
```

`?product=` is resolved first, the year list is rebuilt from the chosen product, and
`?year=` is matched against *that* list (`pickStartYear()`); `?focus=` is independent of
both. Verified in a browser across eight combinations.

The one trap: every fallback is **silent**. `?year=1995` opens on 1996 and `?product=99`
opens on Roundwood, neither with any warning. Harmless today — all three shipped products
carry the identical contiguous 1996–2023 range, checked in the payload — but a fourth
product with a shorter range would make a stale deep link land on the wrong year in front
of an audience, looking authoritative. Worth a `console.warn` in `pickStartYear()` before
any product is added.

**A short MP4 per product** — three 20-second clips instead of one 60-second one — if the
social post is a thread rather than a single post.

---

## Why no GIF

It was the first idea and it is wrong for every channel here. A dark basemap with
additive-blended dots is the worst case for a 256-colour palette: the cream→brick ramp
bands visibly. It would cost several MB in the repository, and the site takes a live
iframe, the lecture takes a live iframe, and the social platform converts GIFs to video
regardless. Three channels, zero of them better served by a GIF.
