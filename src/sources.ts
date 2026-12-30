// Reading the "sources" setting and pulling photos out of feeds. Nothing in
// here touches the page: feed markup is parsed with DOMParser and only
// URLs and plain text come out.

export interface Photo {
  url: string;
  title: string;
}

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const IP_RE = /^\d+(\.\d+){3}$/;
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
const MRSS = "search.yahoo.com/mrss";

/** Turns one line of the sources setting into an https URL, or null. */
export function normaliseLine(line: string): URL | null {
  let s = line.trim();
  if (!s || s.startsWith("#")) return null;
  if (s.toLowerCase().startsWith("webcal://")) s = "https://" + s.slice(9);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.port !== "" || u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!HOST_RE.test(host) || IP_RE.test(host)) return null;
  return u;
}

/** The https URLs in the sources setting, in order. */
export function sourceUrls(sources: string): URL[] {
  return sources
    .split(/\s+/)
    .map(normaliseLine)
    .filter((u): u is URL => u !== null);
}

/**
 * The hosts the TV's proxy will fetch for this widget: those of the URLs
 * in the sources setting. Mirrors tvshell's widgets.URLHosts.
 */
export function allowedHosts(sources: string): Set<string> {
  return new Set(sourceUrls(sources).map((u) => u.hostname.toLowerCase().replace(/\.$/, "")));
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

/** A line such as https://live.staticflickr.com/ that only allows a host. */
export function isBareHost(u: URL): boolean {
  return (u.pathname === "/" || u.pathname === "") && u.search === "";
}

export function looksLikeImage(u: URL): boolean {
  return IMAGE_EXT_RE.test(u.pathname);
}

export function isImageType(type: string | null | undefined): boolean {
  return !!type && type.trim().toLowerCase().startsWith("image/");
}

/** Resolves a (possibly relative or http) image URL to https, or null. */
export function resolveImageUrl(raw: string | null | undefined, base: string): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim(), base);
  } catch {
    return null;
  }
  if (u.protocol === "http:") u.protocol = "https:";
  if (u.protocol !== "https:") return null;
  return u.href;
}

function stripHtml(s: string): string {
  if (!s.includes("<") && !s.includes("&")) return s.replace(/\s+/g, " ").trim();
  const doc = new DOMParser().parseFromString(s, "text/html");
  return (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function descendants(el: Element): Element[] {
  return Array.from(el.getElementsByTagName("*"));
}

function isMedia(el: Element, name: string): boolean {
  return (
    el.localName === name &&
    ((el.namespaceURI ?? "").includes(MRSS) || el.prefix === "media")
  );
}

/**
 * The largest candidate in an img srcset ("a.jpg 480w, b.jpg 960w" or
 * "a.jpg 1x, b.jpg 2x"), or null. Feeds often put a small thumbnail in src
 * and bigger sizes in srcset; a TV wants the big one.
 */
export function largestSrcset(srcset: string | null): string | null {
  if (!srcset) return null;
  let best: string | null = null;
  let bestSize = 0;
  for (const part of srcset.split(",")) {
    const [url, desc = "1x"] = part.trim().split(/\s+/);
    if (!url) continue;
    const m = /^(\d+(?:\.\d+)?)([wx])$/.exec(desc);
    if (!m) continue;
    // Compare widths and densities on one scale (1x ≈ 1000px).
    const size = m[2] === "w" ? Number(m[1]) : Number(m[1]) * 1000;
    if (size > bestSize) {
      best = url;
      bestSize = size;
    }
  }
  return best;
}

function imgUrl(img: Element): string | null {
  return largestSrcset(img.getAttribute("srcset")) ?? img.getAttribute("src");
}

function firstImgInHtml(container: Element): string | null {
  // Atom type="xhtml" content has real child elements.
  const direct = descendants(container).find((e) => e.localName === "img");
  if (direct) return imgUrl(direct);
  const html = container.textContent ?? "";
  if (!html.includes("<")) return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const img = doc.querySelector("img[src], img[srcset]");
  return img ? imgUrl(img) : null;
}

function childText(item: Element, name: string): string {
  const el = Array.from(item.children).find((c) => c.localName === name);
  return el?.textContent ?? "";
}

/** The image for one RSS item or Atom entry, in order of preference. */
function itemImage(item: Element, base: string): string | null {
  const all = descendants(item);

  for (const el of all) {
    if (!isMedia(el, "content")) continue;
    const medium = el.getAttribute("medium");
    const type = el.getAttribute("type");
    const url = el.getAttribute("url");
    if (medium === "image" || isImageType(type)) {
      const r = resolveImageUrl(url, base);
      if (r) return r;
    } else if (!medium && !type && url) {
      const r = resolveImageUrl(url, base);
      if (r && looksLikeImage(new URL(r))) return r;
    }
  }

  for (const el of all) {
    if (!isMedia(el, "thumbnail")) continue;
    const r = resolveImageUrl(el.getAttribute("url"), base);
    if (r) return r;
  }

  for (const el of Array.from(item.children)) {
    if (el.localName === "enclosure" && isImageType(el.getAttribute("type"))) {
      const r = resolveImageUrl(el.getAttribute("url"), base);
      if (r) return r;
    }
    if (
      el.localName === "link" &&
      el.getAttribute("rel") === "enclosure" &&
      isImageType(el.getAttribute("type"))
    ) {
      const r = resolveImageUrl(el.getAttribute("href"), base);
      if (r) return r;
    }
  }

  for (const name of ["description", "encoded", "content", "summary"]) {
    for (const el of Array.from(item.children)) {
      if (el.localName !== name) continue;
      if (name === "content" && isMedia(el, "content")) continue;
      const r = resolveImageUrl(firstImgInHtml(el), base);
      if (r) return r;
    }
  }
  return null;
}

/** True if the text parses as an RSS, RDF or Atom document. */
export function parseFeedDocument(text: string): Document | null {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const root = doc.documentElement;
  if (!root || doc.getElementsByTagName("parsererror").length > 0) return null;
  if (!["rss", "feed", "RDF"].includes(root.localName)) return null;
  return doc;
}

/**
 * The photos in an RSS or Atom feed. Items without a usable image are
 * left out. Image URLs are resolved against the feed's URL.
 */
export function extractFeedPhotos(text: string, feedUrl: string): Photo[] | null {
  const doc = parseFeedDocument(text);
  if (!doc) return null;
  const items = Array.from(doc.getElementsByTagName("*")).filter(
    (e) => e.localName === "item" || e.localName === "entry",
  );
  const out: Photo[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const url = itemImage(item, feedUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: stripHtml(childText(item, "title")) });
  }
  return out;
}

export interface FilterResult {
  photos: Photo[];
  /** Hosts of images that were skipped because the proxy won't fetch them. */
  skippedHosts: string[];
}

/** Keeps photos whose host the proxy allows; reports the others' hosts. */
export function filterByHost(photos: Photo[], hosts: Set<string>): FilterResult {
  const kept: Photo[] = [];
  const skipped = new Map<string, number>();
  for (const p of photos) {
    const h = hostOf(p.url);
    if (hosts.has(h)) kept.push(p);
    else if (h) skipped.set(h, (skipped.get(h) ?? 0) + 1);
  }
  const skippedHosts = [...skipped.entries()].sort((a, b) => b[1] - a[1]).map(([h]) => h);
  return { photos: kept, skippedHosts };
}

export type Fetcher = (url: string) => Promise<Response>;

export interface LoadResult extends FilterResult {
  /** Sources that couldn't be fetched or weren't images or feeds. */
  failed: number;
}

/**
 * Reads every source line: direct image links become photos as they are;
 * other links are fetched once and kept if they turn out to be an image or
 * a feed. Bare host lines (https://host/) only widen the allowed hosts.
 */
export async function loadSources(
  sources: string,
  fetcher: Fetcher,
  onImageFetched: () => void = () => {},
): Promise<LoadResult> {
  const hosts = allowedHosts(sources);
  const all: Photo[] = [];
  let failed = 0;
  for (const u of sourceUrls(sources)) {
    if (looksLikeImage(u)) {
      all.push({ url: u.href, title: "" });
      continue;
    }
    if (isBareHost(u)) continue;
    try {
      const r = await fetcher(u.href);
      if (!r.ok) {
        failed++;
        continue;
      }
      const type = r.headers.get("content-type");
      if (isImageType(type)) {
        // It is an image; drop the body, the slideshow fetches it again.
        onImageFetched();
        void r.body?.cancel().catch(() => {});
        all.push({ url: u.href, title: "" });
        continue;
      }
      const photos = extractFeedPhotos(await r.text(), u.href);
      if (photos === null) failed++;
      else all.push(...photos);
    } catch {
      failed++;
    }
  }
  const seen = new Set<string>();
  const unique = all.filter((p) => (seen.has(p.url) ? false : (seen.add(p.url), true)));
  return { ...filterByHost(unique, hosts), failed };
}
