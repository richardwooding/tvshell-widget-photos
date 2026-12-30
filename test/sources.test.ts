import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  allowedHosts,
  extractFeedPhotos,
  filterByHost,
  isBareHost,
  largestSrcset,
  loadSources,
  normaliseLine,
  sourceUrls,
} from "../src/sources";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");

describe("extractFeedPhotos: RSS", () => {
  const photos = extractFeedPhotos(fixture("rss-media.xml"), "https://photos.example.org/feed.xml")!;

  it("prefers media:content with medium=image", () => {
    expect(photos[0]).toEqual({
      url: "https://photos.example.org/img/sunrise-2048.jpg",
      title: "Sunrise over Muizenberg",
    });
  });

  it("falls back to media:thumbnail when media:content is a video", () => {
    expect(photos[1].url).toBe("https://photos.example.org/img/waves-poster.jpg");
  });

  it("uses an image enclosure, upgraded to https, and skips non-image enclosures", () => {
    expect(photos[2]).toEqual({ url: "https://photos.example.org/img/kalk-bay.webp", title: "Kalk Bay harbour" });
  });

  it("takes the first img in the description, resolved against the feed URL, as plain text title", () => {
    expect(photos[3]).toEqual({ url: "https://photos.example.org/img/boats.jpg", title: "Fishing boats at dawn" });
  });

  it("reads content:encoded and leaves out items with no image", () => {
    expect(photos[4].url).toBe("https://cdn.example.net/u/2026/lighthouse.png");
    expect(photos).toHaveLength(5);
  });

  it("never inserts feed HTML into the page", () => {
    expect(document.body.innerHTML).toBe("");
  });
});

describe("extractFeedPhotos: Flickr-style Atom", () => {
  const photos = extractFeedPhotos(
    fixture("flickr-atom.xml"),
    "https://www.flickr.com/services/feeds/photos_public.gne?id=12345678@N00&format=atom",
  )!;

  it("uses the large enclosure rather than the small img in the content", () => {
    expect(photos[0]).toEqual({
      url: "https://live.staticflickr.com/65535/54100000001_abcdef0123_b.jpg",
      title: "Table Mountain from Bloubergstrand",
    });
    expect(photos[1].url).toBe("https://live.staticflickr.com/65535/54100000002_0123abcdef_b.jpg");
  });

  it("finds an img in xhtml content", () => {
    expect(photos[2].url).toBe("https://live.staticflickr.com/65535/54100000003_feedface00_m.jpg");
    expect(photos).toHaveLength(3);
  });
});

describe("extractFeedPhotos: not a feed", () => {
  it("returns null for HTML or junk", () => {
    expect(extractFeedPhotos("<!doctype html><html><body>hi</body></html>", "https://a.example.com/")).toBeNull();
    expect(extractFeedPhotos("not xml at all <", "https://a.example.com/")).toBeNull();
  });
});

describe("source lines and hosts", () => {
  const sources = [
    "https://www.flickr.com/services/feeds/photos_public.gne?id=1@N00&format=atom",
    "  https://live.staticflickr.com/  ",
    "webcal://Cal.Example.com/x.jpg",
    "http://insecure.example.com/a.jpg",
    "https://10.0.0.1/a.jpg",
    "https://port.example.com:8443/a.jpg",
    "not a url",
    "",
  ].join("\n");

  it("keeps only https (and webcal) URLs with DNS hosts and default ports", () => {
    expect(sourceUrls(sources).map((u) => u.hostname)).toEqual([
      "www.flickr.com",
      "live.staticflickr.com",
      "cal.example.com",
    ]);
    expect([...allowedHosts(sources)]).toEqual(["www.flickr.com", "live.staticflickr.com", "cal.example.com"]);
  });

  it("recognises bare host lines", () => {
    expect(isBareHost(normaliseLine("https://live.staticflickr.com/")!)).toBe(true);
    expect(isBareHost(normaliseLine("https://live.staticflickr.com")!)).toBe(true);
    expect(isBareHost(normaliseLine("https://example.com/feed")!)).toBe(false);
    expect(isBareHost(normaliseLine("https://example.com/?feed=rss2")!)).toBe(false);
  });

  it("filters photos to allowed hosts and reports the others, most common first", () => {
    const r = filterByHost(
      [
        { url: "https://a.example.com/1.jpg", title: "" },
        { url: "https://cdn.example.net/2.jpg", title: "" },
        { url: "https://img.example.org/3.jpg", title: "" },
        { url: "https://img.example.org/4.jpg", title: "" },
      ],
      new Set(["a.example.com"]),
    );
    expect(r.photos.map((p) => p.url)).toEqual(["https://a.example.com/1.jpg"]);
    expect(r.skippedHosts).toEqual(["img.example.org", "cdn.example.net"]);
  });
});

function response(body: string, type: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": type } });
}

describe("loadSources", () => {
  it("skips CDN images until their host is added", async () => {
    const feed = "https://www.flickr.com/services/feeds/photos_public.gne?id=1@N00&format=atom";
    const fetcher = vi.fn(async () => response(fixture("flickr-atom.xml"), "application/atom+xml"));
    const before = await loadSources(feed, fetcher);
    expect(before.photos).toEqual([]);
    expect(before.skippedHosts).toEqual(["live.staticflickr.com"]);

    const after = await loadSources(`${feed}\nhttps://live.staticflickr.com/`, fetcher);
    expect(after.photos).toHaveLength(3);
    // The bare host line is not fetched.
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("takes direct image links without fetching, and detects images by Content-Type", async () => {
    const onImage = vi.fn();
    const fetcher = vi.fn(async (url: string) =>
      url.includes("photo?id=7") ? response("x", "image/jpeg") : response("<html></html>", "text/html"),
    );
    const r = await loadSources(
      "https://a.example.com/one.JPG\nhttps://a.example.com/photo?id=7\nhttps://a.example.com/page",
      fetcher,
      onImage,
    );
    expect(r.photos.map((p) => p.url)).toEqual([
      "https://a.example.com/one.JPG",
      "https://a.example.com/photo?id=7",
    ]);
    expect(r.failed).toBe(1);
    expect(onImage).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("counts failed fetches", async () => {
    const r = await loadSources("https://a.example.com/feed\nhttps://b.example.com/feed", async (u) => {
      if (u.includes("a.")) throw new Error("network");
      return response("nope", "text/plain", 404);
    });
    expect(r).toEqual({ photos: [], skippedHosts: [], failed: 2 });
  });
});

describe("larger images from srcset", () => {
  it("picks the widest or densest candidate", () => {
    expect(largestSrcset("a.jpg 300w, b.jpg 960w, c.jpg 640w")).toBe("b.jpg");
    expect(largestSrcset("a.jpg 1.5x, b.jpg 2x")).toBe("b.jpg");
    expect(largestSrcset("")).toBeNull();
    expect(largestSrcset("a.jpg big")).toBeNull();
  });

  it("uses the big image from a Wikimedia-style description", () => {
    const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><item><title>Fog</title>
      <description>&lt;img src="https://thumb.example.org/300px-fog.jpg" srcset="https://thumb.example.org/450px-fog.jpg 1.5x, https://thumb.example.org/960px-fog.jpg 2x" width="300"&gt;</description>
      </item></channel></rss>`;
    expect(extractFeedPhotos(rss, "https://example.org/feed")![0].url).toBe("https://thumb.example.org/960px-fog.jpg");
  });
});
