// VideoReviewPlayer — RV-style A/B frame-sequence review player.
// Side-effect-free module: only exports the class (ComfyUI auto-imports every
// .js under WEB_DIRECTORY, so nothing may run at import time).

const MAX_CONCURRENT_LOADS = 8;
const FPS_OPTIONS = [4, 8, 12, 24, 48, 96];
const MODES = [
  ["wipeH", "Wipe H"],
  ["wipeV", "Wipe V"],
  ["side", "Side by Side"],
  ["diff", "Difference"],
  ["abflip", "A/B Flip"],
];

// Loop control cycles through these in order.
const LOOP_MODES = [
  ["once", "→", "Play once (no loop)"],
  ["loop", "↻", "Loop"],
  ["bounce", "⇄", "Bounce (ping-pong)"],
];

const STYLE_ID = "vr-player-style";
const CSS = `
.vr-root { display:flex; flex-direction:column; width:100%; height:100%; background:#111;
  color:#ccc; font-family:sans-serif; font-size:12px; outline:none; border-radius:4px; overflow:hidden; }
.vr-root:focus { box-shadow: inset 0 0 0 1px #58f; }
.vr-viewport { position:relative; flex:1 1 auto; min-height:0; }
.vr-canvas { position:absolute; inset:0; width:100%; height:100%; }
.vr-overlay { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center;
  justify-content:center; gap:10px; background:rgba(0,0,0,.55); pointer-events:none; text-align:center; }
.vr-progressbar { width:70%; height:8px; background:#222; border:1px solid #333; border-radius:4px; overflow:hidden; }
.vr-progressbar > div { height:100%; background:#3fb950; width:0%; transition:width .08s linear; }
.vr-flip { position:absolute; top:6px; left:6px; z-index:3; background:rgba(0,0,0,0.6); color:#fff;
  border:1px solid rgba(255,255,255,0.45); border-radius:3px; font-weight:bold; font-size:13px;
  min-width:28px; height:24px; cursor:pointer; pointer-events:auto; }
.vr-flip:hover { background:rgba(40,74,106,0.9); border-color:#58f; }
.vr-badge { position:absolute; top:4px; left:50%; transform:translateX(-50%);
  background:rgba(170,80,20,.9); color:#fff; padding:2px 8px; border-radius:3px;
  pointer-events:none; font-size:11px; white-space:nowrap; z-index:2; }
.vr-controls { display:flex; align-items:center; gap:4px; height:40px; padding:0 6px;
  background:#1c1c1c; flex:0 0 auto; }
.vr-controls button { background:#2a2a2a; color:#ccc; border:1px solid #3a3a3a; border-radius:3px;
  height:24px; min-width:26px; cursor:pointer; padding:0 4px; font-size:12px; line-height:1; }
.vr-controls button:hover { background:#383838; }
.vr-controls button.vr-on { background:#2a4a6a; border-color:#58f; color:#fff; }
.vr-controls select { background:#2a2a2a; color:#ccc; border:1px solid #3a3a3a; border-radius:3px; height:24px; }
.vr-scrub { flex:1 1 auto; min-width:40px; }
.vr-counter { min-width:64px; text-align:center; font-variant-numeric:tabular-nums; }
.vr-info { flex:0 0 auto; background:#181818; border-top:1px solid #2a2a2a; }
.vr-info-header { padding:5px 8px; cursor:pointer; color:#9a9a9a; user-select:none; font-size:11px; }
.vr-info-header:hover { color:#fff; }
.vr-info-body { padding:0 10px 8px; color:#bbb; font-size:11px; line-height:1.6; }
.vr-info-body .vr-k { color:#7fb0ff; }
.vr-info-body .vr-dim { color:#777; }
`;

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.appendChild(s);
}

function fitRect(imgW, imgH, boxX, boxY, boxW, boxH) {
  const scale = Math.min(boxW / imgW, boxH / imgH);
  const w = imgW * scale;
  const h = imgH * scale;
  return { x: boxX + (boxW - w) / 2, y: boxY + (boxH - h) / 2, w, h };
}

export class VideoReviewPlayer {
  constructor(node, api) {
    this.node = node;
    this.api = api;
    ensureStyle();

    this.s = {
      generation: 0,
      a: [], // [{url, img|null, status:'pending'|'ok'|'err'}]
      b: [],
      frameCount: 0,
      cur: 0,
      playing: false,
      dir: 1,
      loopMode: "loop", // 'once' | 'loop' | 'bounce'
      fps: 24,
      userFps: false, // user touched the fps select; node fps no longer overrides
      mode: "wipeH",
      wipe: 0.5,
      abShow: "a", // which stream A/B Flip mode is showing
      aspect: 9 / 16, // h/w of stream A
      loaded: 0,
      errored: 0,
      total: 0,
      badge: "",
      info: null, // { aW,aH,aCount, bW,bH,bCount }
    };
    this.queue = [];
    this.inflight = 0;
    this.raf = 0;
    this.lastTs = 0;
    this.acc = 0;
    this.dragging = false;
    this.infoOpen = false;

    this.#buildDom();
    this.#showMessage("Run workflow to load frames");
    this.ro = new ResizeObserver(() => this.#resizeCanvas());
    this.ro.observe(this.viewportEl);
  }

  get rootEl() {
    return this.root;
  }

  get aspect() {
    return this.s.aspect;
  }

  // ------------------------------------------------------------------ DOM

  #buildDom() {
    const root = (this.root = document.createElement("div"));
    root.className = "vr-root";
    root.tabIndex = 0;

    const viewport = (this.viewportEl = document.createElement("div"));
    viewport.className = "vr-viewport";
    const canvas = (this.canvas = document.createElement("canvas"));
    canvas.className = "vr-canvas";
    this.ctx = canvas.getContext("2d");
    viewport.appendChild(canvas);

    // A/B Flip button — an on-screen clickable label (only shown in A/B Flip mode).
    const flipBtn = (this.flipBtn = document.createElement("button"));
    flipBtn.className = "vr-flip";
    flipBtn.textContent = "A";
    flipBtn.title = "Click to flip between A and B";
    flipBtn.style.display = "none";
    flipBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.#toggleAB();
      this.root.focus();
    });
    flipBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    viewport.appendChild(flipBtn);

    const overlay = (this.overlayEl = document.createElement("div"));
    overlay.className = "vr-overlay";
    this.overlayText = document.createElement("div");
    this.progressBar = document.createElement("div");
    this.progressBar.className = "vr-progressbar";
    this.progressFill = document.createElement("div");
    this.progressBar.appendChild(this.progressFill);
    overlay.append(this.overlayText, this.progressBar);
    viewport.appendChild(overlay);

    const badge = (this.badgeEl = document.createElement("div"));
    badge.className = "vr-badge";
    badge.style.display = "none";
    viewport.appendChild(badge);

    const controls = document.createElement("div");
    controls.className = "vr-controls";

    const btn = (label, title, onclick) => {
      const b = document.createElement("button");
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        onclick();
        this.root.focus();
      });
      controls.appendChild(b);
      return b;
    };

    btn("⏮", "First frame (Home)", () => this.seek(0));
    btn("❮", "Step back (←)", () => this.step(-1));
    this.btnPlayRev = btn("◀", "Play reverse", () => this.play(-1));
    this.btnPause = btn("⏸", "Pause", () => this.pause());
    this.btnPlayFwd = btn("▶", "Play forward (Space)", () => this.play(1));
    btn("❯", "Step forward (→)", () => this.step(1));
    btn("⏭", "Last frame (End)", () => this.seek(this.s.frameCount - 1));

    const scrub = (this.scrubEl = document.createElement("input"));
    scrub.type = "range";
    scrub.className = "vr-scrub";
    scrub.min = 0;
    scrub.max = 0;
    scrub.step = 1;
    scrub.value = 0;
    scrub.addEventListener("input", (e) => {
      e.stopPropagation();
      this.pause();
      this.seek(parseInt(scrub.value, 10) || 0);
    });
    scrub.addEventListener("pointerdown", (e) => e.stopPropagation());
    controls.appendChild(scrub);

    this.counterEl = document.createElement("span");
    this.counterEl.className = "vr-counter";
    this.counterEl.textContent = "– / –";
    controls.appendChild(this.counterEl);

    const fpsSel = (this.fpsSel = document.createElement("select"));
    fpsSel.title = "Playback FPS";
    for (const f of FPS_OPTIONS) {
      const o = document.createElement("option");
      o.value = String(f);
      o.textContent = `${f} fps`;
      fpsSel.appendChild(o);
    }
    fpsSel.value = "24";
    fpsSel.addEventListener("change", (e) => {
      e.stopPropagation();
      this.s.userFps = true;
      this.setFps(parseFloat(fpsSel.value));
    });
    fpsSel.addEventListener("pointerdown", (e) => e.stopPropagation());
    controls.appendChild(fpsSel);

    const modeSel = (this.modeSel = document.createElement("select"));
    modeSel.title = "Compare mode";
    for (const [value, label] of MODES) {
      const o = document.createElement("option");
      o.value = value;
      o.textContent = label;
      modeSel.appendChild(o);
    }
    modeSel.addEventListener("change", (e) => {
      e.stopPropagation();
      this.setMode(modeSel.value);
    });
    modeSel.addEventListener("pointerdown", (e) => e.stopPropagation());
    controls.appendChild(modeSel);

    this.btnLoop = btn("↻", "Loop", () => this.cycleLoopMode());
    this.#syncLoopBtn();

    // --- collapsible info section (very bottom) ---
    const info = document.createElement("div");
    info.className = "vr-info";
    const infoHeader = (this.infoHeader = document.createElement("div"));
    infoHeader.className = "vr-info-header";
    infoHeader.textContent = "▸ Info";
    infoHeader.addEventListener("click", (e) => {
      e.stopPropagation();
      this.#toggleInfo();
    });
    const infoBody = (this.infoBody = document.createElement("div"));
    infoBody.className = "vr-info-body";
    infoBody.style.display = "none";
    infoBody.innerHTML = '<span class="vr-dim">Run the workflow to load clip info.</span>';
    info.append(infoHeader, infoBody);

    root.append(viewport, controls, info);

    // --- viewport interaction (wipe drag) ---
    canvas.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      this.root.focus();
      if (this.s.mode === "wipeH" || this.s.mode === "wipeV") {
        this.dragging = true;
        this.#wipeFromEvent(e); // place wipe before capture: capture can throw
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {}
      }
    });
    canvas.addEventListener("pointermove", (e) => {
      if (this.dragging) {
        e.stopPropagation();
        this.#wipeFromEvent(e);
      }
    });
    canvas.addEventListener("pointerup", (e) => {
      if (this.dragging) {
        this.dragging = false;
        canvas.releasePointerCapture(e.pointerId);
      }
    });
    // Deliberately NOT intercepting wheel: graph zoom must keep working.

    // --- keyboard (root element only; never the document) ---
    root.addEventListener("keydown", (e) => {
      let handled = true;
      switch (e.key) {
        case "ArrowLeft":
          this.step(-1);
          break;
        case "ArrowRight":
          this.step(1);
          break;
        case " ":
          this.togglePlay();
          break;
        case "Home":
          this.seek(0);
          break;
        case "End":
          this.seek(this.s.frameCount - 1);
          break;
        default:
          handled = false;
      }
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
  }

  #wipeFromEvent(e) {
    const r = this.canvas.getBoundingClientRect();
    if (this.s.mode === "wipeV") {
      this.s.wipe = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    } else {
      this.s.wipe = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    }
    this.#draw();
  }

  #toggleAB() {
    this.s.abShow = this.s.abShow === "a" ? "b" : "a";
    this.flipBtn.textContent = this.s.abShow.toUpperCase();
    this.#draw();
  }

  #toggleInfo() {
    this.infoOpen = !this.infoOpen;
    this.infoBody.style.display = this.infoOpen ? "" : "none";
    this.infoHeader.textContent = (this.infoOpen ? "▾ " : "▸ ") + "Info";
  }

  #updateInfo() {
    const i = this.s.info;
    if (!i) {
      this.infoBody.innerHTML = '<span class="vr-dim">Run the workflow to load clip info.</span>';
      return;
    }
    const fmtRes = (w, h) => (w && h ? `${w}×${h}` : "—");
    const rows = [
      `<div><span class="vr-k">A</span> &nbsp;${fmtRes(i.aW, i.aH)} &nbsp;·&nbsp; ${i.aCount} frames</div>`,
    ];
    if (i.bCount != null) {
      rows.push(
        `<div><span class="vr-k">B</span> &nbsp;${fmtRes(i.bW, i.bH)} &nbsp;·&nbsp; ${i.bCount} frames</div>`
      );
    }
    rows.push(
      `<div class="vr-dim">Base fps ${i.baseFps} &nbsp;·&nbsp; timeline ${this.s.frameCount} frames</div>`
    );
    this.infoBody.innerHTML = rows.join("");
  }

  // ------------------------------------------------------------ load/unload

  load(payload) {
    const aList = payload?.a_frames ?? [];
    const bList = payload?.b_frames ?? [];
    if (!aList.length) return;

    this.pause();
    this.s.generation++;
    this.#abortPending();

    const toEntry = (f) => ({
      url: this.api.apiURL(
        `/view?filename=${encodeURIComponent(f.filename)}&type=${f.type}&subfolder=${encodeURIComponent(
          f.subfolder ?? ""
        )}`
      ),
      img: null,
      status: "pending",
    });
    this.s.a = aList.map(toEntry);
    this.s.b = bList.map(toEntry);
    this.s.frameCount = Math.max(this.s.a.length, this.s.b.length);
    this.s.cur = 0;
    this.s.abShow = "a";
    this.s.loaded = 0;
    this.s.errored = 0;
    this.s.total = this.s.a.length + this.s.b.length;

    const aSize = payload.a_size?.[0];
    const bSize = payload.b_size?.[0];
    if (aSize?.[0] > 0) this.s.aspect = aSize[1] / aSize[0];

    const nodeFps = payload.fps?.[0];
    if (nodeFps && !this.s.userFps) this.setFps(nodeFps);

    // Clip info for the collapsible panel.
    this.s.info = {
      aW: aSize?.[0],
      aH: aSize?.[1],
      aCount: this.s.a.length,
      bW: this.s.b.length ? bSize?.[0] : null,
      bH: this.s.b.length ? bSize?.[1] : null,
      bCount: this.s.b.length ? this.s.b.length : null,
      baseFps: nodeFps ?? this.s.fps,
    };
    this.#updateInfo();

    // Mismatch badges — visible, never silently conformed (see plan).
    const badges = [];
    if (this.s.b.length && this.s.a.length !== this.s.b.length) {
      badges.push(`A ${this.s.a.length}f · B ${this.s.b.length}f`);
    }
    if (aSize && bSize && (aSize[0] !== bSize[0] || aSize[1] !== bSize[1])) {
      badges.push(`A ${aSize[0]}×${aSize[1]} · B ${bSize[0]}×${bSize[1]}`);
    }
    this.s.badge = badges.join("  —  ");
    this.badgeEl.textContent = this.s.badge;
    this.badgeEl.style.display = this.s.badge ? "" : "none";

    // Single-stream mode: hide compare-mode select when there is no B.
    this.modeSel.style.display = this.s.b.length ? "" : "none";
    // Keep flip button state consistent with the current mode.
    this.flipBtn.textContent = "A";
    this.flipBtn.style.display = this.s.mode === "abflip" && this.s.b.length ? "" : "none";

    // Interleave A/B so the first frames of both streams arrive first.
    this.queue = [];
    for (let i = 0; i < this.s.frameCount; i++) {
      if (i < this.s.a.length) this.queue.push(this.s.a[i]);
      if (i < this.s.b.length) this.queue.push(this.s.b[i]);
    }
    this.#updateProgress();
    this.#pumpQueue();

    this.scrubEl.max = this.s.frameCount - 1;
    this.#syncTransportUi();
    this.#draw();
  }

  destroy() {
    this.pause();
    this.s.generation++;
    this.#abortPending();
    this.ro.disconnect();
  }

  #abortPending() {
    for (const list of [this.s.a, this.s.b]) {
      for (const e of list) {
        if (e.status === "pending" && e.img) e.img.src = "";
      }
    }
    this.queue = [];
    this.inflight = 0;
  }

  #pumpQueue() {
    const gen = this.s.generation;
    while (this.inflight < MAX_CONCURRENT_LOADS && this.queue.length) {
      const entry = this.queue.shift();
      if (entry.status !== "pending" || entry.img) continue;
      const img = new Image();
      img.decoding = "async";
      entry.img = img;
      this.inflight++;
      const done = (ok) => {
        if (gen !== this.s.generation) return; // stale generation
        this.inflight--;
        entry.status = ok ? "ok" : "err";
        if (ok) this.s.loaded++;
        else this.s.errored++;
        this.#updateProgress();
        // Redraw if this frame is currently displayed.
        const aIdx = this.s.a.indexOf(entry);
        const bIdx = this.s.b.indexOf(entry);
        const shownA = Math.min(this.s.cur, this.s.a.length - 1);
        const shownB = Math.min(this.s.cur, this.s.b.length - 1);
        if (aIdx === shownA || bIdx === shownB) this.#draw();
        this.#pumpQueue();
      };
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = entry.url;
    }
  }

  #prioritize(index) {
    // Move the current frame pair to the front of the pending queue.
    const wanted = [];
    if (index < this.s.a.length) wanted.push(this.s.a[index]);
    if (index < this.s.b.length) wanted.push(this.s.b[index]);
    for (const e of wanted.reverse()) {
      const qi = this.queue.indexOf(e);
      if (qi > 0) {
        this.queue.splice(qi, 1);
        this.queue.unshift(e);
      }
    }
    this.#pumpQueue();
  }

  #updateProgress() {
    const { loaded, errored, total } = this.s;
    const doneCount = loaded + errored;
    if (!total) {
      this.#showMessage("Run workflow to load frames");
      return;
    }
    const firstA = this.s.a[0];
    if ((firstA && firstA.status === "err") || (errored === total && total > 0)) {
      // temp files are gone (typically after a server restart)
      this.#showMessage("Frames unavailable — re-run the workflow");
      return;
    }
    if (doneCount < total) {
      this.overlayEl.style.display = "";
      this.overlayText.textContent = `Loading ${doneCount}/${total}`;
      this.progressBar.style.display = "";
      this.progressFill.style.width = `${Math.round((doneCount / total) * 100)}%`;
    } else {
      this.overlayEl.style.display = "none";
    }
  }

  #showMessage(text) {
    this.overlayEl.style.display = "";
    this.overlayText.textContent = text;
    this.progressBar.style.display = "none";
  }

  // ------------------------------------------------------------- transport

  play(dir = 1) {
    if (!this.s.frameCount) return;
    this.s.dir = dir;
    if (!this.s.playing) {
      this.s.playing = true;
      this.lastTs = performance.now();
      this.acc = 0;
      this.raf = requestAnimationFrame(this.#tick);
    }
    this.#syncTransportUi();
  }

  pause() {
    this.s.playing = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.#syncTransportUi();
  }

  togglePlay() {
    if (this.s.playing) this.pause();
    else this.play(this.s.dir || 1);
  }

  step(delta) {
    if (!this.s.frameCount) return;
    this.pause();
    const n = this.s.frameCount;
    let next = this.s.cur + delta;
    // Manual stepping wraps only in Loop mode; clamps in Once/Bounce.
    if (this.s.loopMode === "loop") next = ((next % n) + n) % n;
    else next = Math.min(n - 1, Math.max(0, next));
    this.s.cur = next;
    this.#prioritize(next);
    this.#syncTransportUi();
    this.#draw();
  }

  seek(index) {
    if (!this.s.frameCount) return;
    this.pause();
    this.s.cur = Math.min(this.s.frameCount - 1, Math.max(0, index));
    this.#prioritize(this.s.cur);
    this.#syncTransportUi();
    this.#draw();
  }

  setFps(fps) {
    this.s.fps = fps;
    // Inject a non-standard rate (e.g. 30 from the node widget) into the select.
    if (![...this.fpsSel.options].some((o) => parseFloat(o.value) === fps)) {
      const o = document.createElement("option");
      o.value = String(fps);
      o.textContent = `${fps} fps`;
      this.fpsSel.appendChild(o);
    }
    this.fpsSel.value = String(fps);
  }

  setMode(mode) {
    this.s.mode = mode;
    this.modeSel.value = mode;
    this.flipBtn.style.display = mode === "abflip" && this.s.b.length ? "" : "none";
    if (mode === "abflip") this.flipBtn.textContent = this.s.abShow.toUpperCase();
    this.canvas.style.cursor =
      mode === "wipeH" ? "ew-resize" : mode === "wipeV" ? "ns-resize" : "default";
    this.#draw();
  }

  cycleLoopMode() {
    const idx = LOOP_MODES.findIndex(([m]) => m === this.s.loopMode);
    this.s.loopMode = LOOP_MODES[(idx + 1) % LOOP_MODES.length][0];
    this.#syncLoopBtn();
  }

  #syncLoopBtn() {
    const [mode, icon, title] = LOOP_MODES.find(([m]) => m === this.s.loopMode);
    this.btnLoop.textContent = icon;
    this.btnLoop.title = title;
    this.btnLoop.classList.toggle("vr-on", mode !== "once");
  }

  #tick = (ts) => {
    if (!this.s.playing) return;
    this.acc += ts - this.lastTs;
    this.lastTs = ts;
    const dur = 1000 / this.s.fps;
    if (this.acc > 4 * dur) this.acc = dur; // clamp after a background-tab stall
    let advanced = false;
    while (this.acc >= dur) {
      this.acc -= dur;
      this.#advance();
      advanced = true;
      if (!this.s.playing) break; // hit a non-looping end
    }
    if (advanced) {
      this.#syncTransportUi();
      this.#draw();
    }
    if (this.s.playing) this.raf = requestAnimationFrame(this.#tick);
  };

  #advance() {
    const n = this.s.frameCount;
    if (n <= 1) return;
    const next = this.s.cur + this.s.dir;
    if (this.s.loopMode === "bounce") {
      if (next < 0) {
        this.s.dir = 1;
        this.s.cur = Math.min(n - 1, 1);
      } else if (next >= n) {
        this.s.dir = -1;
        this.s.cur = Math.max(0, n - 2);
      } else {
        this.s.cur = next;
      }
    } else if (this.s.loopMode === "loop") {
      this.s.cur = ((next % n) + n) % n;
    } else {
      // once
      if (next < 0 || next >= n) this.pause(); // hold at the end
      else this.s.cur = next;
    }
  }

  #syncTransportUi() {
    const { cur, frameCount, playing, dir } = this.s;
    this.counterEl.textContent = frameCount ? `${cur + 1} / ${frameCount}` : "– / –";
    if (frameCount) this.scrubEl.value = cur;
    this.btnPlayFwd.classList.toggle("vr-on", playing && dir === 1);
    this.btnPlayRev.classList.toggle("vr-on", playing && dir === -1);
  }

  // ---------------------------------------------------------------- render

  #resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.viewportEl.clientWidth;
    const h = this.viewportEl.clientHeight;
    if (!w || !h) return;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.#draw();
  }

  #entryAt(list, index) {
    if (!list.length) return null;
    return list[Math.min(index, list.length - 1)]; // hold last frame of shorter stream
  }

  #draw() {
    const ctx = this.ctx;
    const W = this.viewportEl.clientWidth;
    const H = this.viewportEl.clientHeight;
    if (!W || !H) return;
    ctx.fillStyle = "#111";
    ctx.fillRect(0, 0, W, H);
    if (!this.s.frameCount) return;

    const a = this.#entryAt(this.s.a, this.s.cur);
    const b = this.#entryAt(this.s.b, this.s.cur);
    const single = !this.s.b.length;
    const mode = single ? "single" : this.s.mode;

    if (mode === "abflip") {
      // Full-frame single stream; the on-screen flip button is the A/B label.
      const entry = this.s.abShow === "a" ? a : b;
      this.#drawEntry(ctx, entry, 0, 0, W, H);
      return;
    }

    if (mode === "side") {
      const rA = this.#drawEntry(ctx, a, 0, 0, W / 2, H);
      const rB = this.#drawEntry(ctx, b, W / 2, 0, W / 2, H);
      this.#label(ctx, "A", rA);
      this.#label(ctx, "B", rB, true);
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.beginPath();
      ctx.moveTo(W / 2, 0);
      ctx.lineTo(W / 2, H);
      ctx.stroke();
      return;
    }

    // All remaining modes composite A and B into the SAME rect (pixel-aligned).
    const rect = this.#drawEntry(ctx, a, 0, 0, W, H);
    if (mode === "single" || !rect) return;

    if (mode === "diff") {
      const prev = ctx.globalCompositeOperation;
      ctx.globalCompositeOperation = "difference";
      this.#drawEntry(ctx, b, 0, 0, W, H, rect);
      ctx.globalCompositeOperation = prev;
      return;
    }

    // wipeH / wipeV
    const horizontal = mode === "wipeH";
    const cut = horizontal ? rect.x + rect.w * this.s.wipe : rect.y + rect.h * this.s.wipe;
    ctx.save();
    ctx.beginPath();
    if (horizontal) ctx.rect(cut, rect.y, rect.x + rect.w - cut, rect.h);
    else ctx.rect(rect.x, cut, rect.w, rect.y + rect.h - cut);
    ctx.clip();
    this.#drawEntry(ctx, b, 0, 0, W, H, rect);
    ctx.restore();

    // Divider + grab handle (difference composite stays visible on any content).
    const prev = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = "difference";
    ctx.strokeStyle = "#fff";
    ctx.beginPath();
    if (horizontal) {
      ctx.moveTo(cut, rect.y);
      ctx.lineTo(cut, rect.y + rect.h);
    } else {
      ctx.moveTo(rect.x, cut);
      ctx.lineTo(rect.x + rect.w, cut);
    }
    ctx.stroke();
    ctx.globalCompositeOperation = prev;
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    if (horizontal) ctx.arc(cut, rect.y + rect.h / 2, 4, 0, Math.PI * 2);
    else ctx.arc(rect.x + rect.w / 2, cut, 4, 0, Math.PI * 2);
    ctx.fill();

    this.#label(ctx, "A", rect);
    this.#label(ctx, "B", rect, true);
  }

  // Draws an entry letterboxed into the given box. If `forceRect` is passed the
  // image is drawn into that exact rect instead (pixel alignment for wipe/diff,
  // B distorts when aspect differs — mismatch badge makes that visible).
  // Returns the rect used, or null if nothing drawable.
  #drawEntry(ctx, entry, x, y, w, h, forceRect = null) {
    if (!entry) return null;
    if (entry.status === "ok" && entry.img?.naturalWidth) {
      const r =
        forceRect ?? fitRect(entry.img.naturalWidth, entry.img.naturalHeight, x, y, w, h);
      ctx.drawImage(entry.img, r.x, r.y, r.w, r.h);
      return r;
    }
    // Placeholder for a frame that is still loading or missing.
    const r = forceRect ?? fitRect(16, 16 * this.s.aspect, x, y, w, h);
    ctx.fillStyle = "#1a1a1a";
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.fillStyle = "#555";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      entry.status === "err" ? "missing" : "loading…",
      r.x + r.w / 2,
      r.y + r.h / 2
    );
    return r;
  }

  #label(ctx, text, rect, right = false) {
    if (!rect) return;
    ctx.font = "bold 11px sans-serif";
    ctx.textBaseline = "top";
    ctx.textAlign = right ? "right" : "left";
    const x = right ? rect.x + rect.w - 6 : rect.x + 6;
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    const tw = ctx.measureText(text).width;
    ctx.fillRect(right ? x - tw - 3 : x - 3, rect.y + 4, tw + 6, 15);
    ctx.fillStyle = "#fff";
    ctx.fillText(text, x, rect.y + 6);
  }
}
