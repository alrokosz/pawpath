"""Stage 1: USGS 3DEP LiDAR → 1 m grids for the whole data area (slow; run once).

Fetches points tile by tile (with an overlap margin so ground under big buildings can be
filled from real neighbours) and writes, per 1 m cell:
  dem   ground elevation (filled under buildings by nearest ground)
  dsm   highest non-ground, non-bridge return (≥ dem)
  tall  number of returns more than 2 m above ground
  multi … of which came from a multi-return pulse (leaves/branches split the beam; roofs don't)
  gnd   number of ground returns (how much the laser saw *through* whatever is above)

Usage: python -I scripts/lidar/grids.py OUT.npz   (needs: pip install "laspy[lazrs]" numpy scipy)
"""
import sys, os, time, json, datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from scipy import ndimage as ndi
import ept

# Keep in sync with scripts/overpass.mjs  [south, west, north, east]
S, W, N, E = 44.968, -93.287, 45.010, -93.243
TILE = 0.006          # degrees of lng/lat per fetch tile (~470 × 670 m)
MARGIN = 0.0008       # ~60–90 m overlap

C = 1.0 / np.cos(np.radians((S + N) / 2))   # one real metre in EPSG:3857 units
X0, Y0 = ept.merc(W, S)
X1, Y1 = ept.merc(E, N)
GW, GH = int((X1 - X0) / C) + 1, int((Y1 - Y0) / C) + 1


def main(out):
    dem = np.full((GH, GW), np.nan, np.float32)
    dsm = np.full((GH, GW), np.nan, np.float32)
    tall = np.zeros((GH, GW), np.uint16)
    multi = np.zeros((GH, GW), np.uint16)
    gnd = np.zeros((GH, GW), np.uint16)
    lats = np.arange(S, N, TILE)
    lngs = np.arange(W, E, TILE)
    n, t0 = len(lats) * len(lngs), time.time()
    for a, la in enumerate(lats):
        for b, lo in enumerate(lngs):
            k = a * len(lngs) + b + 1
            l0, a0 = lo - MARGIN, la - MARGIN
            l1, a1 = min(lo + TILE, E) + MARGIN, min(la + TILE, N) + MARGIN
            xyz, cls, ret, nret = ept.fetch(l0, a0, l1, a1, log=lambda *_: None)
            # local grid for tile+margin, aligned to the global grid
            gx0 = int(np.floor((ept.merc(l0, a0)[0] - X0) / C))
            gy0 = int(np.floor((Y1 - ept.merc(l1, a1)[1]) / C))
            ix = np.floor((xyz[:, 0] - X0) / C).astype(int) - gx0
            iy = np.floor((Y1 - xyz[:, 1]) / C).astype(int) - gy0
            w, h = ix.max() + 1, iy.max() + 1
            ok = (ix >= 0) & (iy >= 0)
            lin = iy * w + ix
            g = ok & (cls == 2)
            ldem = np.full(w * h, np.inf); np.minimum.at(ldem, lin[g], xyz[g, 2]); ldem = ldem.reshape(h, w)
            hole = ~np.isfinite(ldem)
            if hole.all():
                continue
            ldem = ldem[tuple(ndi.distance_transform_edt(hole, return_distances=False, return_indices=True))]
            o = ok & (cls == 1)
            ldsm = np.full(w * h, -np.inf); np.maximum.at(ldsm, lin[o], xyz[o, 2]); ldsm = np.maximum(ldsm.reshape(h, w), ldem)
            hag = xyz[:, 2] - ldem.ravel()[np.clip(lin, 0, w * h - 1)]
            tl = o & (hag > 2.0)
            ltall = np.bincount(lin[tl], minlength=w * h).reshape(h, w)
            lmulti = np.bincount(lin[tl & (nret > 1)], minlength=w * h).reshape(h, w)
            lgnd = np.bincount(lin[g], minlength=w * h).reshape(h, w)
            # copy the tile interior (no margin) into the global grids
            ix0 = int(np.floor((ept.merc(lo, la)[0] - X0) / C)); ix1 = int(np.floor((ept.merc(min(lo + TILE, E), la)[0] - X0) / C))
            iy0 = int(np.floor((Y1 - ept.merc(lo, min(la + TILE, N))[1]) / C)); iy1 = int(np.floor((Y1 - ept.merc(lo, la)[1]) / C))
            ix0, iy0 = max(ix0, 0), max(iy0, 0); ix1, iy1 = min(ix1, GW), min(iy1, GH)
            sl = (slice(iy0 - gy0, iy1 - gy0), slice(ix0 - gx0, ix1 - gx0))
            G = (slice(iy0, iy1), slice(ix0, ix1))
            dem[G] = ldem[sl]; dsm[G] = ldsm[sl]
            tall[G] = np.minimum(ltall[sl], 65535); multi[G] = np.minimum(lmulti[sl], 65535); gnd[G] = np.minimum(lgnd[sl], 65535)
            el = time.time() - t0
            print(f"tile {k}/{n}: {len(cls):,} pts · {el/60:.1f} min elapsed, ~{el/k*(n-k)/60:.1f} min left", flush=True)
    np.savez_compressed(out, dem=dem, dsm=dsm, tall=tall, multi=multi, gnd=gnd,
                        bbox=np.array([S, W, N, E]), cell=np.array([C, X0, Y1]))
    print("missing cells:", int(np.isnan(dem).sum()), "of", dem.size)


if __name__ == "__main__":
    main(sys.argv[1])
