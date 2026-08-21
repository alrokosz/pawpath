"""Fetch USGS 3DEP LiDAR points for a lon/lat box from the public AWS Entwine (EPT) copy.

EPT stores the point cloud as an octree of small LAZ chunks, so we only download the chunks
that overlap our box instead of whole 100 MB+ tiles. Points come back in EPSG:3857 metres.
"""
import io, json, math, urllib.request
from concurrent.futures import ThreadPoolExecutor
import laspy, numpy as np

BASE = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/MN_CentralMissRiver_4_B22"


def get(url, tries=4):
    for k in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return r.read()
        except Exception:
            if k == tries - 1:
                raise


def merc(lon, lat):
    return lon * 20037508.34 / 180, math.log(math.tan((90 + lat) * math.pi / 360)) * 6378137


def fetch(lon0, lat0, lon1, lat1, max_depth=11, workers=16, log=print):
    """max_depth 11 ≈ 8 points/m² — plenty for a 1 m grid; the full cloud is ~25× that."""
    meta = json.loads(get(f"{BASE}/ept.json"))
    b = meta["bounds"]
    x0, y0 = merc(lon0, lat0)
    x1, y1 = merc(lon1, lat1)

    def node_box(d, x, y):
        s = (b[3] - b[0]) / 2**d
        return b[0] + x * s, b[1] + y * s, s

    def hits(key):
        d, x, y, _ = map(int, key.split("-"))
        nx, ny, s = node_box(d, x, y)
        return nx < x1 and nx + s > x0 and ny < y1 and ny + s > y0

    # Walk the hierarchy, following sub-hierarchy files only where they overlap the box.
    keys, pending = [], ["0-0-0-0"]
    while pending:
        with ThreadPoolExecutor(workers) as ex:
            pages = list(ex.map(lambda k: json.loads(get(f"{BASE}/ept-hierarchy/{k}.json")), pending))
        pending = []
        for page in pages:
            for k, n in page.items():
                if int(k.split('-')[0]) > max_depth or not hits(k):
                    continue
                if n == -1:
                    pending.append(k)
                elif n > 0:
                    keys.append(k)
    log(f"  {len(keys)} chunks overlap")

    def load(k):
        las = laspy.read(io.BytesIO(get(f"{BASE}/ept-data/{k}.laz")))
        x, y = np.asarray(las.x), np.asarray(las.y)
        m = (x >= x0) & (x < x1) & (y >= y0) & (y < y1)
        return np.column_stack([x[m], y[m], np.asarray(las.z)[m]]), np.asarray(las.classification)[m], np.asarray(las.return_number)[m], np.asarray(las.number_of_returns)[m]

    with ThreadPoolExecutor(workers) as ex:
        parts = list(ex.map(load, keys))
    xyz = np.concatenate([p[0] for p in parts])
    cls = np.concatenate([p[1] for p in parts])
    ret = np.concatenate([p[2] for p in parts])
    nret = np.concatenate([p[3] for p in parts])
    return xyz, cls, ret, nret
