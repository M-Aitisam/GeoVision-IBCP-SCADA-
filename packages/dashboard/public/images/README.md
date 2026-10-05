# Image assets

## `terrain-contours.svg` — shipped, required by nothing

Hand-authored topographic backdrop used by `PageHero`. It is committed, weighs a
few kB, and inherits the hero's text colour through `currentColor`, so it follows
the theme.

It is **illustrative of terrain in general** — it is not a map of anywhere, and
it is never presented as an observation. That distinction matters on a page whose
purpose is reporting real satellite data: a decorative photograph of farmland
can be mistaken for imagery the platform produced, a contour drawing cannot.

## `geovision-dashboard.jpg` — optional

**It is optional.** Without it the hero renders its layered CSS + SVG backdrop
and looks finished. `PageHero` no longer requests it by default — requesting an
absent file logged a 404 in the browser console on every dashboard load, which
`onError` cannot suppress. To use it, add the file here and pass
`imageSrc="/images/geovision-dashboard.jpg"` to the dashboard's `<PageHero>`.

| File | Purpose | Required |
|---|---|---|
| `geovision-dashboard.jpg` | photographic layer behind the dashboard hero | no |

### What the image should show

Relevant to the platform, not generic stock:

- agricultural land and irrigation patterns from the air or from orbit
- river systems, the Indus basin, reservoirs, flood plains
- dry or drought-affected terrain
- vegetation gradients, field mosaics

Avoid: people, offices, generic "technology" abstractions, anything with
burned-in branding, captions or graticule labels that would read as fake data.

### Treatment

The hero masks the photograph to the right-hand side and holds it at 40%
opacity under two gradient scrims, so the heading always sits over gradient
rather than over the picture. Fine detail is therefore wasted — a wide, simple
composition with an uncluttered left third works best.

### Encoding

Aim for **under 300 kB**. `images.unoptimized` is set in `next.config.js`
(required by `output: 'export'`), so Next does not resize or re-encode this for
you — whatever you commit is what ships.

```bash
# 2000px wide, progressive, stripped of metadata
ffmpeg -i source.jpg -vf "scale=2000:-2" -q:v 6 geovision-dashboard.jpg

# or with ImageMagick
magick source.jpg -resize 2000x -strip -quality 82 -interlace Plane geovision-dashboard.jpg
```

### Sourcing

Public-domain sources suitable for this imagery:

- NASA Earth Observatory — https://earthobservatory.nasa.gov/
- NASA Scientific Visualization Studio — https://svs.gsfc.nasa.gov/
- ESA Copernicus / Sentinel Hub — https://www.esa.int/
- USGS EarthExplorer — https://earthexplorer.usgs.gov/

Check the licence for each image before shipping it. NASA and USGS material is
generally public domain; ESA Copernicus data carries its own attribution terms.
