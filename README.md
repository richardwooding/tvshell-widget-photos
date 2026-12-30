# tvshell photo frame widget

A crossfading slideshow of photos for the [tvshell](https://github.com/richardwooding/tvshell)
TV home screen. Give it direct image links, photo feeds (RSS or Atom, such
as a Flickr public feed or a photo blog), or both.

Sizes: 8×6 (default), 6×4, 12×8 and 24×14 (full screen).

## Install

On the TV's admin page (`http://tvshell.local/admin/`), go to **Widgets** and
install:

```
richardwooding/tvshell-widget-photos
```

Add `@v0.1.0` to pin a version. Then add it to the layout and put your links
in its settings.

## Settings

| Setting | Default | |
| --- | --- | --- |
| Photos (`sources`) | (required) | One https link per line: an image, or a photo feed. |
| Seconds per photo (`seconds`) | 20 | At least 5. |
| Fit (`fit`) | cover | `cover` fills the tile and crops; `contain` shows the whole photo. |
| Shuffle (`shuffle`) | on | A new random order each round. |
| Show caption (`showCaption`) | off | The photo's title from the feed, at the bottom. |

### Links and image hosts

Each line is one of:

- **An image**: a link ending in `.jpg`, `.png`, `.webp`, `.gif`, `.avif` or
  `.bmp`, or any link that answers with an `image/*` type.
- **A feed**: RSS or Atom. For each item the widget uses `media:content`
  (an image), then `media:thumbnail`, then an image `enclosure`, then the first
  `<img>` in the item's description or content.
- **An image host**: a bare address such as `https://live.staticflickr.com/`.
  It isn't fetched; it only allows images from that site.

The TV only lets the widget fetch from the sites named in these links. Feeds
often put their images on another site (a CDN), and those photos are skipped
until you allow that site. The widget tells you which site to add. For
example, a Flickr public feed needs two lines:

```
https://www.flickr.com/services/feeds/photos_public.gne?id=YOUR_ID&format=atom
https://live.staticflickr.com/
```

The list of links is read again every 30 minutes.

## Privacy and the TV

- Everything goes through the TV's proxy, which only reaches the sites in your
  links. No cookies or keys are sent.
- Photos are fetched one at a time, never faster than one every 3 seconds, and
  only the photo on screen and the next one are kept in memory, which suits a
  Raspberry Pi. Very large images (over 8 MiB) can't be shown.
- The slideshow pauses while its page is hidden.
- Feed text is shown as plain text; feed HTML is never put into the page.

## Develop

`npm install`, then:

- `npm test` runs the unit tests (feed parsing, host filtering, rotation order
  and the slideshow with a fake context).
- `npm run pack` builds `widget.zip` and its checksum.
- `preview/index.html` mounts the built widget at every size with generated
  photos: run `npm run build`, serve the repo root over http and open
  `/preview/`.

Releases are published by pushing a tag that matches `version` in
`tvshell-widget.json` (for example `v0.1.0`).

This repo started from
[tvshell-widget-template](https://github.com/richardwooding/tvshell-widget-template);
see [docs/widgets.md](https://github.com/richardwooding/tvshell/blob/main/docs/widgets.md)
for the manifest reference and the sandbox rules.

MIT licence.
