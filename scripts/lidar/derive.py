"""Stage 2: 1 m LiDAR grids → building heights + individual tree crowns (fast; rerun freely).

  python -I scripts/lidar/derive.py GRIDS.npz [preview.png]

Rewrites public/data/north-loop-buildings.json with measured heights (keeps the OSM height
where a footprint has too few LiDAR cells) and writes public/data/north-loop-trees.json:
  trees: [[lng, lat, radius_m, height_m, evergreen(0/1)], …]
"""
import sys, os, json
import numpy as np
from scipy import ndimage as ndi
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
BUILDINGS = os.path.join(ROOT, "public/data/north-loop-buildings.json")
TREES = os.path.join(ROOT, "public/data/north-loop-trees.json")

G = np.load(sys.argv[1])
C, X0, Y1 = G["cell"]
dem, dsm = G["dem"], G["dsm"]
tall, multi, gnd = G["tall"].astype(float), G["multi"].astype(float), G["gnd"].astype(float)
H, W = dem.shape
ndsm = np.nan_to_num(dsm - dem, nan=0.0)
R = 6378137.0


def merc(lon, lat):
    return lon * 20037508.34 / 180, np.log(np.tan((90 + lat) * np.pi / 360)) * R


def unmerc(x, y):
    return x * 180 / 20037508.34, np.degrees(2 * np.arctan(np.exp(y / R)) - np.pi / 2)


# ── Building footprints → raster of ids ──
data = json.load(open(BUILDINGS))
B = data["buildings"]
img = Image.new("I", (W, H), 0)
dr = ImageDraw.Draw(img)
for k, b in enumerate(B, 1):
    pts = []
    for lo, la in b["ring"]:
        x, y = merc(lo, la)
        pts.append(((x - X0) / C, (Y1 - y) / C))
    if len(pts) >= 3:
        dr.polygon(pts, fill=k)
foot = np.array(img)

# ── Building heights: 75th percentile of height-above-ground inside the (eroded) footprint.
#    p75 rather than max so rooftop mechanicals and a small tower on a podium don't make the
#    whole footprint cast a tower-length shadow. ──
inner = ndi.grey_erosion(foot, size=3)            # drop edge cells that straddle the wall
inner[inner != foot] = 0
ids = inner.ravel()
order = np.argsort(ids, kind="stable")
sid = ids[order]
starts = np.searchsorted(sid, np.arange(1, len(B) + 2))
vals = ndsm.ravel()[order]
src = {"lidar": 0, "osm": 0}
diffs = []
for k, b in enumerate(B, 1):
    v = vals[starts[k - 1]:starts[k]]
    v = v[v > 1.0]
    if len(v) >= 12:
        h = float(np.percentile(v, 75))
        if 2.5 <= h <= 250:
            diffs.append(h - b["h"])
            b.pop("hs", None)
            b["h"] = round(h, 1)
            src["lidar"] += 1
            continue
    src["osm"] += 1
data["heights"] = "USGS 3DEP LiDAR 2022 (p75 of height above ground in footprint); OSM where absent"
json.dump(data, open(BUILDINGS, "w"), separators=(",", ":"))
d = np.array(diffs)
print(f"buildings: {src}  lidar−previous median {np.median(d):+.1f} m, |Δ|>5 m: {int((abs(d) > 5).sum())}")

# ── Vegetation mask ──
mfrac = np.where(tall > 0, multi / np.maximum(tall, 1), 0)
notb = ~ndi.binary_dilation(foot > 0, iterations=2)
veg = notb & (ndsm > 2.5) & (mfrac > 0.25)
sq = np.ones((3, 3), bool)
veg = ndi.binary_opening(veg, structure=sq)       # drops wires/poles (< 3 m wide)
veg = ndi.binary_closing(veg, structure=sq, iterations=2) & notb & (ndsm > 2.0)
lab, n = ndi.label(veg)
sizes = ndi.sum(veg, lab, np.arange(1, n + 1))
veg &= np.isin(lab, 1 + np.flatnonzero(sizes >= 12))

# ── Individual crowns: local maxima of the smoothed canopy height model, cells assigned to
#    the nearest maximum (cheap watershed stand-in), one circle per segment. ──
chm = ndi.gaussian_filter(np.where(veg, ndsm, 0), 1.2)
peaks = veg & (chm == ndi.maximum_filter(chm, size=7)) & (chm > 3)
mk, nm = ndi.label(peaks)
_, (iy, ix) = ndi.distance_transform_edt(mk == 0, return_indices=True)
seg = np.where(veg, mk[iy, ix], 0)
idx = np.arange(1, nm + 1)
area = ndi.sum(veg, seg, idx)
hmax = ndi.maximum(ndsm, seg, idx)
cy, cx = np.array(ndi.center_of_mass(veg, seg, idx)).T
# Evergreen vs deciduous: the 2022 flights were leaf-off, so bare deciduous crowns let lots of
# pulses through to the ground; evergreen crowns don't.
seen = ndi.sum(gnd, seg, idx) / np.maximum(ndi.sum(gnd + tall, seg, idx), 1)
keep = area >= 6
r = np.sqrt(area / np.pi)
ever_thresh = float(sys.argv[3]) if len(sys.argv) > 3 else 0.12
ever = seen < ever_thresh
print(f"trees: {int(keep.sum())}  radius p50 {np.median(r[keep]):.1f} m, height p50/p90 {np.percentile(hmax[keep], [50, 90]).round(1)}")
print("ground-penetration percentiles p5/p25/p50/p75:", np.percentile(seen[keep], [5, 25, 50, 75]).round(2),
      f"→ evergreen {100 * (ever & keep).sum() / keep.sum():.1f}%")
lng, lat = unmerc(X0 + (cx + 0.5) * C, Y1 - (cy + 0.5) * C)
# keep only crowns inside the walking area (scripts/area.mjs)
import re
_src = open(os.path.join(ROOT, "scripts/area.mjs")).read()
AREA = np.array(json.loads(re.search(r"export const AREA = (\[.*?\]);", _src, re.S).group(1)))
inside = np.zeros(len(lng), bool)
for (xi, yi), (xj, yj) in zip(AREA, np.roll(AREA, 1, axis=0)):
    cross = (yi > lat) != (yj > lat)
    xint = (xj - xi) * (lat - yi) / np.where(yj == yi, 1e-12, yj - yi) + xi
    inside ^= cross & (lng < xint)
keep &= inside

trees = [[round(float(lng[i]), 6), round(float(lat[i]), 6), round(float(min(r[i], 14)), 1), round(float(hmax[i]), 1), int(ever[i])]
         for i in np.flatnonzero(keep)]
json.dump({"bbox": data["bbox"], "source": "USGS 3DEP LiDAR 2022, crowns detected from canopy height", "trees": trees},
          open(TREES, "w"), separators=(",", ":"))
print(f"canopy cover {100 * veg.mean():.1f}%  → wrote {len(trees)} trees, {os.path.getsize(TREES) // 1024} KB")

if len(sys.argv) > 2:  # preview: buildings by height, crowns as circles (evergreen darker)
    s = 0.5
    im = Image.new("RGB", (int(W * s), int(H * s)), (238, 238, 236))
    d2 = ImageDraw.Draw(im)
    fm = np.array(Image.fromarray((foot > 0).astype(np.uint8) * 255).resize(im.size))
    arr = np.array(im); arr[fm > 0] = (140, 146, 165); im = Image.fromarray(arr); d2 = ImageDraw.Draw(im)
    for i in np.flatnonzero(keep):
        x, y, rr = cx[i] * s, cy[i] * s, r[i] * s
        d2.ellipse([x - rr, y - rr, x + rr, y + rr], fill=(40, 100, 60) if ever[i] else (95, 175, 85))
    im.save(sys.argv[2])
