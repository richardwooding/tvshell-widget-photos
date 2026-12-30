import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WidgetContext } from "@richardwooding/tvshell-widget-sdk";
import { FADE_MS, IMAGE_GAP_MS, RELOAD_MS, mountFrame } from "../src/frame";
import { seededRng } from "../src/rotation";

const FEED = "https://photos.example.org/feed.xml";

function rss(n: number, host = "photos.example.org"): string {
  const items = Array.from(
    { length: n },
    (_, i) =>
      `<item><title>Photo ${i}</title><enclosure url="https://${host}/img/${i}.jpg" type="image/jpeg"/></item>`,
  ).join("");
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`;
}

interface Fake {
  ctx: WidgetContext;
  fetch: ReturnType<typeof vi.fn>;
  fetchTimes: { url: string; at: number }[];
  setVisible(v: boolean): void;
  setSettings(s: Record<string, unknown>): void;
}

function fakeCtx(settings: Record<string, unknown>, routes: (url: string) => Response | Promise<Response>): Fake {
  const settingsCbs: ((s: Record<string, unknown>) => void)[] = [];
  const visCbs: ((v: boolean) => void)[] = [];
  const fetchTimes: { url: string; at: number }[] = [];
  const fetch = vi.fn(async (url: string) => {
    fetchTimes.push({ url, at: Date.now() });
    return routes(url);
  });
  const ctx = {
    id: "io.github.richardwooding.photos",
    instanceId: "i1",
    settings,
    theme: { accent: "#4af" },
    size: { w: 8, h: 6, px: { w: 440, h: 300 } },
    interactive: false,
    onSettings: (cb: (s: Record<string, unknown>) => void) => (settingsCbs.push(cb), () => {}),
    onSize: () => () => {},
    onFocus: () => () => {},
    onEnter: () => () => {},
    onExit: () => () => {},
    onKey: () => () => {},
    onVisibility: (cb: (v: boolean) => void) => (visCbs.push(cb), () => {}),
    exit: () => {},
    fetch,
    asset: (p: string) => p,
  } as unknown as WidgetContext;
  return {
    ctx,
    fetch,
    fetchTimes,
    setVisible: (v) => visCbs.forEach((cb) => cb(v)),
    setSettings: (s) => {
      (ctx as { settings: unknown }).settings = s;
      settingsCbs.forEach((cb) => cb(s));
    },
  };
}

const image = () => new Response(new Blob(["fake"], { type: "image/jpeg" }), { headers: { "content-type": "image/jpeg" } });
const xml = (body: string) => new Response(body, { headers: { "content-type": "application/rss+xml" } });

let live: Set<string>;
let created: number;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-30T10:00:00Z") });
  live = new Set();
  created = 0;
  URL.createObjectURL = vi.fn(() => {
    const u = `blob:test/${++created}`;
    live.add(u);
    return u;
  });
  URL.revokeObjectURL = vi.fn((u: string) => {
    live.delete(u);
  });
  HTMLImageElement.prototype.decode = vi.fn(async () => {});
  document.body.replaceChildren();
});

afterEach(() => {
  vi.useRealTimers();
});

function mount(f: Fake) {
  const root = document.createElement("div");
  document.body.append(root);
  const cleanup = mountFrame(root, f.ctx, { rng: seededRng(1) });
  const shown = () => root.querySelector<HTMLImageElement>(".pf-layer.on");
  const msg = () => {
    const m = root.querySelector<HTMLElement>(".pf-msg")!;
    return m.hidden ? null : m.textContent;
  };
  const caption = () => {
    const c = root.querySelector<HTMLElement>(".pf-caption")!;
    return c.classList.contains("hide") ? null : c.textContent;
  };
  return { root, cleanup, shown, msg, caption };
}

describe("photo frame", () => {
  it("asks for links when there are none", async () => {
    const f = fakeCtx({}, () => image());
    const w = mount(f);
    await vi.advanceTimersByTimeAsync(10);
    expect(w.msg()).toBe("Add photo links in the editor");
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it("shows the first photo with its caption, then crossfades on schedule", async () => {
    const f = fakeCtx({ sources: FEED, seconds: 10, showCaption: true, shuffle: false }, (u) =>
      u === FEED ? xml(rss(3)) : image(),
    );
    const w = mount(f);
    expect(w.msg()).toBe("Loading photos…");
    await vi.advanceTimersByTimeAsync(50);
    expect(w.shown()?.getAttribute("src")).toMatch(/^blob:test\//);
    expect(w.msg()).toBeNull();
    expect(w.caption()).toBe("Photo 0");
    expect(w.shown()!.style.objectFit).toBe("cover");

    // The next photo is preloaded after the fade (and the 3 s image gap),
    // well before it is shown.
    await vi.advanceTimersByTimeAsync(IMAGE_GAP_MS);
    expect(f.fetchTimes.map((x) => x.url)).toEqual([
      FEED,
      "https://photos.example.org/img/0.jpg",
      "https://photos.example.org/img/1.jpg",
    ]);
    expect(w.caption()).toBe("Photo 0");

    await vi.advanceTimersByTimeAsync(10_000 - IMAGE_GAP_MS - 100);
    expect(w.caption()).toBe("Photo 0");
    await vi.advanceTimersByTimeAsync(200);
    expect(w.caption()).toBe("Photo 1");
    w.cleanup();
  });

  it("holds at most two blob URLs and revokes them all on cleanup", async () => {
    const f = fakeCtx({ sources: FEED, seconds: 5 }, (u) => (u === FEED ? xml(rss(4)) : image()));
    const w = mount(f);
    let maxLive = 0;
    for (let t = 0; t < 120_000; t += 100) {
      await vi.advanceTimersByTimeAsync(100);
      maxLive = Math.max(maxLive, live.size);
    }
    expect(created).toBeGreaterThan(15);
    expect(maxLive).toBeLessThanOrEqual(2);
    w.cleanup();
    expect(live.size).toBe(0);
    expect(w.root.childElementCount).toBe(0);
  });

  it("never fetches images less than 3 s apart, even when images fail", async () => {
    let n = 0;
    const f = fakeCtx({ sources: FEED, seconds: 5 }, (u) => {
      if (u === FEED) return xml(rss(5));
      return ++n % 2 ? new Response("gone", { status: 404 }) : image();
    });
    const w = mount(f);
    await vi.advanceTimersByTimeAsync(60_000);
    const times = f.fetchTimes.filter((x) => x.url !== FEED).map((x) => x.at);
    expect(times.length).toBeGreaterThan(5);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(IMAGE_GAP_MS);
    w.cleanup();
  });

  it("explains how to allow images on another host", async () => {
    const f = fakeCtx({ sources: FEED }, (u) => (u === FEED ? xml(rss(2, "cdn.example.net")) : image()));
    const w = mount(f);
    await vi.advanceTimersByTimeAsync(50);
    expect(w.msg()).toBe("These photos are on cdn.example.net. Add https://cdn.example.net/ on its own line to allow it.");
    expect(f.fetch).toHaveBeenCalledTimes(1);

    f.setSettings({ sources: `${FEED}\nhttps://cdn.example.net/` });
    await vi.advanceTimersByTimeAsync(50);
    expect(w.msg()).toBeNull();
    expect(w.shown()).not.toBeNull();
    w.cleanup();
  });

  it("says when nothing could be loaded", async () => {
    const f = fakeCtx({ sources: FEED }, () => new Response("down", { status: 503 }));
    const w = mount(f);
    await vi.advanceTimersByTimeAsync(50);
    expect(w.msg()).toBe("Couldn't load the photo links");
    w.cleanup();
  });

  it("pauses while hidden and re-reads sources every 30 minutes", async () => {
    const f = fakeCtx({ sources: FEED, seconds: 5 }, (u) => (u === FEED ? xml(rss(3)) : image()));
    const w = mount(f);
    await vi.advanceTimersByTimeAsync(20_000);
    f.setVisible(false);
    await vi.advanceTimersByTimeAsync(FADE_MS + 100);
    const before = f.fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(RELOAD_MS * 2);
    expect(f.fetch.mock.calls.length).toBe(before);

    f.setVisible(true);
    await vi.advanceTimersByTimeAsync(100);
    // Hidden for over 30 minutes: the feed is read again.
    expect(f.fetchTimes.some((x) => x.url === FEED && x.at > Date.now() - 1000)).toBe(true);

    const feedReads = () => f.fetchTimes.filter((x) => x.url === FEED).length;
    const reads = feedReads();
    await vi.advanceTimersByTimeAsync(RELOAD_MS + 1000);
    expect(feedReads()).toBe(reads + 1);
    w.cleanup();
  });

  it("applies fit and caption changes without reloading", async () => {
    const f = fakeCtx({ sources: FEED }, (u) => (u === FEED ? xml(rss(2)) : image()));
    const w = mount(f);
    await vi.advanceTimersByTimeAsync(50);
    expect(w.caption()).toBeNull();
    const calls = f.fetch.mock.calls.length;
    f.setSettings({ sources: FEED, fit: "contain", showCaption: true });
    expect(w.shown()!.style.objectFit).toBe("contain");
    expect(w.caption()).toMatch(/^Photo \d$/);
    expect(f.fetch.mock.calls.length).toBe(calls);
    w.cleanup();
  });

  it("never puts feed text into HTML", async () => {
    const evil = `<?xml version="1.0"?><rss version="2.0"><channel><item><title>&lt;img src=x onerror=alert(1)&gt;Hi</title><enclosure url="https://photos.example.org/a.jpg" type="image/jpeg"/></item></channel></rss>`;
    const f = fakeCtx({ sources: FEED, showCaption: true }, (u) => (u === FEED ? xml(evil) : image()));
    const w = mount(f);
    await vi.advanceTimersByTimeAsync(50);
    expect(w.caption()).toBe("Hi");
    expect(w.root.querySelectorAll("img").length).toBe(2);
    w.cleanup();
  });
});
