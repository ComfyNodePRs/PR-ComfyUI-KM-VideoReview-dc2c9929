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
| `fps` | FLOAT | Initial playback rate (default 24). |
| `preview_format` | webp_lossless / webp / jpeg | How preview frames are encoded for the browser. Lossless WebP is pixel-exact. |
| `quality` | INT | For lossy webp/jpeg only. |
| `max_size` | INT | 0 = original resolution. Set e.g. 1080 to downscale 4K previews for speed/memory. |

The node is a pure review sink (like Preview Image) — no outputs.

## Player

- **Compare modes**: Wipe H, Wipe V, Side by Side, Difference (identical frames ⇒ black).
- **Wipe**: click or drag anywhere in the viewport to place the wipe line.
- **Transport**: first / step back / play reverse / pause / play forward / step forward / last,
  FPS dropdown (4 / 8 / 12 / 24 / 48 + your node's rate), loop toggle (on by default),
  timeline scrubber with frame counter.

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
  comfortable. For 4K sources set `max_size` or a lossy `preview_format`.

## Install

Clone (or junction) this folder into `ComfyUI/custom_nodes/` and restart ComfyUI.

## Roadmap

- Color-space transforms (exposure / gamma / sRGB / LUT) via a WebGL renderer
- Native VIDEO input support
- Annotations
