// The photo frame: two stacked <img> layers that crossfade. Only the photo
// on screen and the next one are held as blob URLs at any time.

import type { WidgetContext } from "@richardwooding/tvshell-widget-sdk";
import { Gate, Rotation, type Rng } from "./rotation";
import { isImageType, loadSources, type LoadResult, type Photo } from "./sources";

export const FADE_MS = 1200;
export const IMAGE_GAP_MS = 3000;
export const RELOAD_MS = 30 * 60 * 1000;
const MAX_TRIES = 10;

export interface Settings {
  sources: string;
  seconds: number;
  fit: "cover" | "contain";
  shuffle: boolean;
  showCaption: boolean;
}

export function readSettings(raw: Readonly<Record<string, unknown>>): Settings {
  const n = Number(raw.seconds);
  return {
    sources: typeof raw.sources === "string" ? raw.sources : "",
    seconds: Number.isFinite(n) ? Math.max(5, Math.round(n)) : 20,
    fit: raw.fit === "contain" ? "contain" : "cover",
    shuffle: typeof raw.shuffle === "boolean" ? raw.shuffle : true,
    showCaption: raw.showCaption === true,
  };
}

/** The message to show when there's nothing to display. */
export function emptyMessage(r: LoadResult): string {
  if (r.skippedHosts.length > 0) {
    const h = r.skippedHosts[0];
    return `These photos are on ${h}. Add https://${h}/ on its own line to allow it.`;
  }
  if (r.failed > 0) return "Couldn't load the photo links";
  return "No photos found in these links";
}

const CSS = `
.pf{position:relative;width:100%;height:100%;overflow:hidden;background:transparent}
.pf-layer{position:absolute;inset:0;width:100%;height:100%;opacity:0;transition:opacity ${FADE_MS}ms ease-in-out;display:block}
.pf-layer.on{opacity:1}
.pf-layer:not([src]){visibility:hidden}
.pf-caption{position:absolute;left:0;right:0;bottom:0;padding:12cqh var(--tv-gap,4cqmin) var(--tv-gap,4cqmin);
  background:linear-gradient(to top,rgb(0 0 0 / 75%),rgb(0 0 0 / 0));color:var(--tv-text,#fff);
  font-size:min(9cqh,6cqw);line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  text-shadow:0 0.3cqh 0.8cqh rgb(0 0 0 / 60%);transition:opacity ${FADE_MS}ms}
.pf-caption.hide{opacity:0}
.pf-msg{position:absolute;inset:0;box-sizing:border-box;padding:var(--tv-gap,4cqmin);display:flex;align-items:center;
  justify-content:center;text-align:center;color:var(--tv-muted,#ccc);font-size:min(10cqh,7cqw);line-height:1.25;overflow:hidden}
.pf-msg>span{display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.pf-msg[hidden]{display:none}
/* Big tiles: don't let text grow with the photo. */
@container (min-height: 600px){.pf-caption{font-size:5.5cqh}.pf-msg{font-size:6cqh}}
`;

interface Layer {
  img: HTMLImageElement;
  url: string | null;
  title: string;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}

function loadImage(img: HTMLImageElement, url: string): Promise<void> {
  img.src = url;
  if (typeof img.decode === "function") return img.decode();
  return new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("image failed"));
  });
}

export interface FrameOptions {
  rng?: Rng;
}

export function mountFrame(root: HTMLElement, ctx: WidgetContext, opts: FrameOptions = {}): () => void {
  const style = document.createElement("style");
  style.textContent = CSS;
  const box = el("div", "pf");
  const layers: Layer[] = [0, 1].map(() => {
    const img = el("img", "pf-layer");
    img.alt = "";
    img.decoding = "async";
    box.append(img);
    return { img, url: null, title: "" };
  });
  const caption = el("div", "pf-caption hide");
  const msg = el("div", "pf-msg");
  const msgText = el("span", "");
  msg.append(msgText);
  box.append(caption, msg);
  root.replaceChildren(style, box);

  let settings = readSettings(ctx.settings);
  let photos: Photo[] = [];
  let rotation = new Rotation(0, true);
  let front = 0; // index of the layer on screen
  let backReady = false;
  let shown = false;
  let visible = true;
  let gen = 0;
  let preloading: Promise<boolean> | null = null;
  let fading = false;
  let advanceTimer = 0;
  let reloadTimer = 0;
  let lastLoad = 0;
  const gate = new Gate(IMAGE_GAP_MS);
  const timers = new Set<number>();

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = window.setTimeout(() => {
        timers.delete(t);
        resolve();
      }, ms);
      timers.add(t);
    });

  function message(text: string | null) {
    if (text === null) {
      msg.hidden = true;
      msgText.textContent = "";
    } else {
      msg.hidden = false;
      msgText.textContent = text;
    }
  }

  function applyLook() {
    for (const l of layers) l.img.style.objectFit = settings.fit;
    const title = shown ? layers[front].title : "";
    caption.textContent = title;
    caption.classList.toggle("hide", !settings.showCaption || !title);
  }

  function release(l: Layer) {
    if (l.url) URL.revokeObjectURL(l.url);
    l.url = null;
    l.title = "";
    l.img.removeAttribute("src");
    l.img.classList.remove("on");
  }

  /** Fetches the next photo that loads into the back layer. */
  async function preload(g: number): Promise<boolean> {
    const back = layers[1 - front];
    const tries = Math.min(MAX_TRIES, photos.length);
    for (let i = 0; i < tries; i++) {
      const idx = rotation.next();
      const photo = photos[idx];
      if (!photo) return false;
      const wait = gate.waitMs();
      if (wait > 0) await sleep(wait);
      if (g !== gen || !visible) return false;
      gate.mark();
      let url: string | null = null;
      try {
        const r = await ctx.fetch(photo.url);
        if (g !== gen) return false;
        if (!r.ok) continue;
        const blob = await r.blob();
        if (g !== gen) return false;
        const type = blob.type || r.headers.get("content-type");
        if (type && !isImageType(type)) continue;
        url = URL.createObjectURL(blob);
        if (back.url) URL.revokeObjectURL(back.url);
        back.url = url;
        back.title = photo.title;
        await loadImage(back.img, url);
        if (g !== gen) return false;
        return true;
      } catch {
        if (url && back.url === url) release(back);
        if (g !== gen) return false;
      }
    }
    return false;
  }

  function startPreload(g: number): Promise<boolean> {
    if (!preloading) {
      const p: Promise<boolean> = preload(g).then((ok) => {
        if (preloading === p) preloading = null;
        if (g === gen) backReady = ok;
        return ok;
      });
      preloading = p;
    }
    return preloading;
  }

  function scheduleAdvance(ms: number) {
    clearTimeout(advanceTimer);
    advanceTimer = 0;
    if (visible) advanceTimer = window.setTimeout(() => void advance(gen), ms);
  }

  async function advance(g: number) {
    advanceTimer = 0;
    if (g !== gen || !visible || photos.length === 0) return;
    if (!backReady) {
      const ok = await startPreload(g);
      if (g !== gen || !visible) return;
      if (!ok) {
        if (!shown) message("Couldn't load the photos");
        scheduleAdvance(settings.seconds * 1000);
        return;
      }
    }
    // Crossfade to the back layer.
    const old = front;
    front = 1 - front;
    backReady = false;
    shown = true;
    layers[front].img.classList.add("on");
    layers[old].img.classList.remove("on");
    message(null);
    applyLook();
    scheduleAdvance(settings.seconds * 1000);
    fading = true;
    await sleep(FADE_MS);
    if (g !== gen) return;
    fading = false;
    release(layers[old]);
    if (visible) void startPreload(g);
  }

  async function reload(g: number) {
    lastLoad = Date.now();
    const s = settings;
    if (!s.sources.trim()) {
      photos = [];
      message("Add photo links in the editor");
      return;
    }
    if (!shown) message("Loading photos…");
    const result = await loadSources(s.sources, (u) => ctx.fetch(u), () => gate.mark());
    if (g !== gen) return;
    if (result.photos.length === 0) {
      if (shown && result.failed > 0) return; // keep what we have through an outage
      photos = [];
      for (const l of layers) release(l);
      shown = false;
      backReady = false;
      applyLook();
      message(emptyMessage(result));
      return;
    }
    const changed =
      result.photos.length !== photos.length || result.photos.some((p, i) => p.url !== photos[i]?.url);
    if (changed) {
      photos = result.photos;
      rotation = new Rotation(photos.length, s.shuffle, opts.rng);
    }
    if (!shown && !advanceTimer && !preloading) void advance(g);
  }

  function scheduleReload() {
    clearTimeout(reloadTimer);
    reloadTimer = 0;
    if (!visible) return;
    const due = Math.max(0, lastLoad + RELOAD_MS - Date.now());
    reloadTimer = window.setTimeout(() => {
      reloadTimer = 0;
      void reload(gen).finally(scheduleReload);
    }, due);
  }

  function restart() {
    gen++;
    clearTimeout(advanceTimer);
    advanceTimer = 0;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    preloading = null;
    fading = false;
    for (const l of layers) release(l);
    shown = false;
    backReady = false;
    photos = [];
    front = 0;
    applyLook();
    const g = gen;
    void reload(g).finally(() => g === gen && scheduleReload());
  }

  applyLook();
  restart();

  const offs = [
    ctx.onSettings((raw) => {
      const next = readSettings(raw);
      const reset = next.sources !== settings.sources || next.shuffle !== settings.shuffle;
      settings = next;
      if (reset) restart();
      else {
        applyLook();
        if (shown) scheduleAdvance(settings.seconds * 1000);
      }
    }),
    ctx.onVisibility((v) => {
      if (v === visible) return;
      visible = v;
      if (!v) {
        clearTimeout(advanceTimer);
        clearTimeout(reloadTimer);
        advanceTimer = reloadTimer = 0;
        return;
      }
      if (Date.now() - lastLoad >= RELOAD_MS) {
        const g = gen;
        void reload(g).finally(() => g === gen && scheduleReload());
      } else {
        scheduleReload();
      }
      if (photos.length > 0) {
        if (shown && !backReady && !fading) void startPreload(gen);
        scheduleAdvance(shown ? settings.seconds * 1000 : 0);
      }
    }),
  ];

  return () => {
    gen++;
    clearTimeout(advanceTimer);
    clearTimeout(reloadTimer);
    for (const t of timers) clearTimeout(t);
    timers.clear();
    offs.forEach((off) => off());
    for (const l of layers) release(l);
    root.replaceChildren();
  };
}
