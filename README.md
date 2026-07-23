# VideoReview — RV-style A/B video review inside ComfyUI

An interactive, frame-accurate review player node for professional VFX work — inspired by
Autodesk RV. Feed it two image sequences (what every ComfyUI video pipeline produces) and
review them with a draggable A/B wipe, real transport controls, and exact frame stepping.
No baked-in comparison renders, no `<video>`-element seek slop: every frame you see is the
exact frame, and A/B are synced by construction.

## Node: `Video Review (A/B)`

| Input | Type | Notes |
|---|---|---|
| `images_a` | IMAGE | Required. Frame sequence A. |
| `images_b` | IMAGE | Optional. Frame sequence B — leave unconnected for a single-stream player. |
| `Base fps` | FLOAT | Base playback rate (default 24). The live rate can be changed in the player. |
| `preview_format` | jpeg (low) / webp (mid) / webp lossless (best) | How preview frames are encoded for the browser. **jpeg** is the default — fastest to load; **webp lossless** is pixel-exact but slowest. |
| `quality` | INT | For jpeg / webp only. Ignored for webp lossless. |
| `Playback resolution` | 0.25 / 0.5 / 1:1 / 2X / 4X | Scale the preview frames relative to the source. `1:1` = original. Lower = faster load and less memory; higher just makes bigger previews (no extra detail). |

The node is a pure review sink (like Preview Image) — no outputs.

## Player

- **Compare modes**: Wipe H, Wipe V, Side by Side, Difference (identical frames ⇒ black),
  and **A/B Flip** — a full-frame view with an on-screen **A/B button** you click to flip
  between the two streams in place (RV-style, for spotting changes).
- **Wipe**: click or drag anywhere in the viewport to place the wipe line.
- **Transport**: first / step back / play reverse / pause / play forward / step forward / last,
  playback-FPS dropdown (4 / 8 / 12 / 24 / 48 / 96 + your Base fps), timeline scrubber with
  frame counter.
- **Loop button** cycles three modes: **Once** (→, hold at the end) · **Loop** (↻, wrap) ·
  **Bounce** (⇄, ping-pong start→end→start). Defaults to Loop.
- **Info panel** (collapsible, at the bottom): resolution and frame count for A and B, plus
  base fps and timeline length.

### Fast encode + progress bar

Frame encoding is threaded across CPU cores, so a ~50-frame clip pair encodes in seconds
rather than minutes. Progress is shown two ways: the **node's green execution progress bar**
(like VHS) advances while frames encode, and once the browser starts fetching them a green
bar inside the player shows download progress. The transport is usable as soon as the first
frames arrive.

### Keyboard (click the player first — hotkeys are active only while it has focus)

| Key | Action |
|---|---|
| `←` / `→` | Step one frame back / forward |
| `Space` | Play / pause |
| `Home` / `End` | First / last frame |

## Behavior notes

- **Mismatched lengths**: timeline spans the longer sequence; the shorter one holds its last
  frame. A warning badge shows both counts — nothing is silently hidden.
- **Mismatched resolutions**: both streams draw into the same rect so wipe/difference stay
  pixel-aligned (B stretches if aspect differs); a badge shows both sizes. No silent resampling.
- Preview frames live in ComfyUI's `temp` directory: they survive browser reloads but are
  cleared when the ComfyUI server restarts — the player will ask you to re-run the workflow.
- Frames are **not** saved into the workflow JSON.
- Practical limits: browser memory is the ceiling — a few hundred 1080p frames per stream is
  comfortable. For 4K sources drop `Playback resolution` to `0.5`/`0.25` or use the jpeg
  `preview_format`.

## Install

Clone (or junction) this folder into `ComfyUI/custom_nodes/` and restart ComfyUI.

## Roadmap

- Color-space transforms (exposure / gamma / sRGB / LUT) via a WebGL renderer
- Native VIDEO input support
- Annotations
