"""Numeric core of plot_center_v3.py, for the same in-memory grid the JS port reads."""
import json, sys
from pathlib import Path

import numpy as np
from scipy import ndimage, signal
from shapely.affinity import scale as sscale
from shapely.affinity import translate
from shapely.geometry import shape
from shapely.ops import unary_union
from skimage.registration import phase_cross_correlation
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis


def lowpct(img, res, win, pct=5):
    H, W = img.shape
    bs = max(1, int(round(0.25 / res)))
    hb, wb = H // bs, W // bs
    zb = img[: hb * bs, : wb * bs].reshape(hb, bs, wb, bs).transpose(0, 2, 1, 3).reshape(hb, wb, -1)
    zb = np.percentile(zb, pct, axis=2)
    base = ndimage.percentile_filter(zb, pct, size=max(3, int(round(win / 0.25))))
    base = ndimage.zoom(base, (H / hb, W / wb), order=1)[:H, :W]
    return np.pad(base, ((0, H - base.shape[0]), (0, W - base.shape[1])), mode="edge")


def fill(x):
    m = np.isfinite(x)
    if m.all():
        return x
    idx = ndimage.distance_transform_edt(~m, return_distances=False, return_indices=True)
    return x[tuple(idx)]


def run(r, g, b, z, dtm, plots, res, minx, maxy, params):
    H, W = z.shape
    valid = (r + g + b) > 0
    zv = np.isfinite(z) & (z > -1000)
    z = z.copy()
    z[~zv] = np.nan
    valid = valid & zv
    zf = fill(z)
    chm_fb = z - lowpct(zf, res, 3.0)
    chm = None
    method = "fallback_dsm_minus_p5_3m"
    dv = np.isfinite(dtm) & zv
    if dv.mean() > 0.2:
        dtf = fill(dtm)
        def gm(x):
            return ndimage.gaussian_gradient_magnitude(x, 2.0)
        gs, gt = gm(zf), gm(dtf)
        ts = min(1024, H // 2, W // 2)
        cands = [(r0, c0) for r0 in np.linspace(0, H - ts, 3).astype(int) for c0 in np.linspace(0, W - ts, 6).astype(int)]
        res_t = []
        for r0, c0 in cands:
            if dv[r0 : r0 + ts, c0 : c0 + ts].mean() < 0.9:
                continue
            A = gs[r0 : r0 + ts, c0 : c0 + ts]
            B = gt[r0 : r0 + ts, c0 : c0 + ts]
            A = np.clip(A, 0, np.percentile(A, 99))
            B = np.clip(B, 0, np.percentile(B, 99))
            sh, err, _ = phase_cross_correlation(A - A.mean(), B - B.mean(), upsample_factor=10, normalization=None)
            Bs = ndimage.shift(B, sh, order=1)
            cc = np.corrcoef(A[20:-20, 20:-20].ravel(), Bs[20:-20, 20:-20].ravel())[0, 1]
            res_t.append((sh[0], sh[1], err, cc))
        lim = 3.0 / res
        good = [t for t in res_t if t[2] <= 0.2 and abs(t[0]) < lim and abs(t[1]) < lim]
        if len(good) < 3:
            good = [t for t in res_t if t[3] >= 0.2 and abs(t[0]) < lim and abs(t[1]) < lim]
        shy = shx = 0.0
        if len(good) >= 3:
            sy = np.array([t[0] for t in good])
            sx = np.array([t[1] for t in good])
            if np.std(sy) * res < 0.3 and np.std(sx) * res < 0.3:
                shy, shx = np.median(sy), np.median(sx)
        dtr = ndimage.shift(dtf, (shy, shx), order=1, mode="nearest")
        finite = ndimage.shift(np.where(np.isfinite(dtm), 1.0, np.nan), (shy, shx), order=0, cval=np.nan)
        dtr[~np.isfinite(finite)] = np.nan
        base5 = lowpct(zf, res, 5.0)
        bare = zv & np.isfinite(dtr) & (z <= base5 + 0.01)
        yy, xx = np.nonzero(bare)
        if len(yy) > 1000:
            k = np.random.default_rng(1).choice(len(yy), min(len(yy), 300000), replace=False)
            yy, xx = yy[k], xx[k]
            dz = (z[yy, xx] - dtr[yy, xx]).astype(np.float64)
            X = np.c_[np.ones(len(yy)), xx * res / 100, yy * res / 100]
            m = np.ones(len(dz), bool)
            for _ in range(5):
                coef, *_ = np.linalg.lstsq(X[m], dz[m], rcond=None)
                resid = dz - X @ coef
                q1, q3 = np.percentile(resid[m], [25, 75])
                m = np.abs(resid - np.median(resid[m])) < 3 * (q3 - q1) + 0.02
            q1, q3 = np.percentile(resid[m], [25, 75])
            iqr = q3 - q1
            if iqr < 0.05:
                Yg, Xg = np.mgrid[0:H, 0:W]
                plane = coef[0] + coef[1] * Xg * res / 100 + coef[2] * Yg * res / 100
                chm = np.clip(z - (dtr + plane), -0.2, 2.0)
                method = "DSM-DTM_reg"
    if chm is None:
        chm = np.clip(chm_fb, -0.2, 2.0)
    with np.errstate(divide="ignore", invalid="ignore"):
        s = r + g + b
        rn, gn, bn = r / s, g / s, b / s
    bright = s / 3
    yellow = (r + g) / 2 - b
    exgr = (2 * gn - rn - bn) - (1.4 * rn - gn)
    gray = bright.copy()
    gray[~valid] = np.nanmean(bright[valid])
    ks = max(3, int(round(0.12 / res)) | 1)
    m1 = ndimage.uniform_filter(gray, ks)
    m2 = ndimage.uniform_filter(gray * gray, ks)
    tex = np.sqrt(np.maximum(m2 - m1 * m1, 0))
    feats = [bright, yellow, exgr, tex]
    glint = ((r > 230) & (g > 230) & (b > 230)) | (r >= 255) | (g >= 255) | (b >= 255)
    valid = valid & ~glint
    geoms = [p["geom"] for p in plots]
    inner = [sscale(gm, 0.6, 0.6, origin="centroid") for gm in geoms]
    allu = unary_union(geoms)
    ring = allu.buffer(0.30).difference(allu.buffer(0.15))
    from rasterio.features import rasterize
    from rasterio.transform import from_origin
    tr = from_origin(minx, maxy, res, res)
    lab = rasterize([(gm, 1) for gm in inner] + [(ring, 2)], out_shape=(H, W), transform=tr, fill=0, dtype="uint8")
    X = np.stack([f[valid] for f in feats], 1)
    y = lab[valid]
    ok = np.all(np.isfinite(X), 1)
    X, y = X[ok], y[ok]
    mu, sd = X.mean(0), X.std(0) + 1e-9
    rng = np.random.default_rng(0)
    i1 = rng.choice(np.where(y == 1)[0], min((y == 1).sum(), 200000), replace=False)
    i2 = rng.choice(np.where(y == 2)[0], min((y == 2).sum(), 200000), replace=False)
    Xs = (np.r_[X[i1], X[i2]] - mu) / sd
    ys = np.r_[np.ones(len(i1)), np.zeros(len(i2))]
    lda = LinearDiscriminantAnalysis().fit(Xs, ys)
    Pp = np.full((H, W), np.nan, np.float32)
    Zf = np.nan_to_num(np.stack([(f[valid] - mu[j]) / sd[j] for j, f in enumerate(feats)], 1))
    Pp[valid] = lda.predict_proba(Zf)[:, 1]

    def zs(x):
        m = np.isfinite(x) & valid
        return (x - np.mean(x[m])) / (np.std(x[m]) + 1e-9)

    f = zs(chm) + 0.5 * zs(Pp)
    f = np.where(np.isfinite(f), f, np.nanmedian(f)).astype(np.float32)
    f = ndimage.gaussian_filter(f, 0.05 / res)
    f = (f - f.mean()) / f.std()

    def kernel(geoms, ox, oy, h, w):
        t2 = from_origin(ox, oy, res, res)
        u = unary_union(geoms)
        kin = rasterize([(gm, 1) for gm in geoms], (h, w), transform=t2, fill=0, dtype="uint8").astype(np.float32)
        kr = rasterize([(u.buffer(params["ring"]).difference(u), 1)], (h, w), transform=t2, fill=0, dtype="uint8").astype(np.float32)
        return kin / max(kin.sum(), 1) - kr / max(kr.sum(), 1)

    def search(geoms, S):
        n = int(round(S / res))
        u = unary_union(geoms)
        bx0, by0, bx1, by1 = u.buffer(params["ring"] + res).bounds
        h = int(np.ceil((by1 - by0) / res))
        w = int(np.ceil((bx1 - bx0) / res))
        K = kernel(geoms, bx0, by1, h, w)
        c0 = int(round((bx0 - minx) / res)) - n
        r0 = int(round((maxy - by1) / res)) - n
        if r0 < 0 or c0 < 0 or r0 + h + 2 * n > H or c0 + w + 2 * n > W:
            return None
        return signal.correlate(f[r0 : r0 + h + 2 * n, c0 : c0 + w + 2 * n], K, mode="valid", method="fft")

    def subpix(m):
        n = (m.shape[0] - 1) // 2
        iy, ix = np.unravel_index(np.argmax(m), m.shape)

        def par(a_, b_, c_):
            d = a_ - 2 * b_ + c_
            return 0.0 if d >= 0 else 0.5 * (a_ - c_) / d

        oy = par(m[iy - 1, ix], m[iy, ix], m[iy + 1, ix]) if 0 < iy < m.shape[0] - 1 else 0
        ox = par(m[iy, ix - 1], m[iy, ix], m[iy, ix + 1]) if 0 < ix < m.shape[1] - 1 else 0
        return (ix + ox - n) * res, -(iy + oy - n) * res

    rows = sorted({p["row"] for p in plots})
    s1 = {}
    for rv in rows:
        ge = [p["geom"] for p in plots if p["row"] == rv]
        idx = [p["i"] for p in plots if p["row"] == rv]
        m = search(ge, params["search"])
        dx, dy = subpix(m)
        for i in idx:
            s1[i] = (dx, dy)

    st = 0.01

    def axes(gm):
        rect = gm.minimum_rotated_rectangle
        c = np.array(rect.exterior.coords)[:4]
        e = [c[1] - c[0], c[2] - c[1]]
        Ls = [np.hypot(*v) for v in e]
        k = int(np.argmax(Ls))
        uv = e[k] / Ls[k]
        if uv[0] < 0:
            uv = -uv
        return uv, Ls[k], Ls[1 - k]

    def sample_profiles(cx, cy, uv, vv, L, Wd):
        us = np.arange(-L / 2 - params["expand"], L / 2 + params["expand"] + 1e-9, st)
        vs = np.arange(-Wd / 2 - params["expand"], Wd / 2 + params["expand"] + 1e-9, st)
        UU, VV = np.meshgrid(us, vs)
        X = cx + UU * uv[0] + VV * vv[0]
        Y = cy + UU * uv[1] + VV * vv[1]
        img = ndimage.map_coordinates(f, [(maxy - Y) / res - 0.5, (X - minx) / res - 0.5], order=1, mode="nearest")
        coords = [(maxy - Y) / res - 0.5, (X - minx) / res - 0.5]
        red, green, blue = [ndimage.map_coordinates(band, coords, order=1, mode="nearest") for band in (r, g, b)]
        total = red + green + blue
        with np.errstate(invalid="ignore", divide="ignore"):
            excess = (3 * green - 2.4 * red - blue) / total
        return us, vs, img, total / 3, excess

    def stepfit(x, p, lo_exp, hi_exp, wtarget=None, balanced=False):
        c1 = np.where(np.abs(x - lo_exp) <= params["edgeWin"])[0]
        c2 = np.where(np.abs(x - hi_exp) <= params["edgeWin"])[0]
        cs = np.r_[0, np.cumsum(p)]
        cs2 = np.r_[0, np.cumsum(p * p)]
        N = len(p)
        tot, tot2 = cs[-1], cs2[-1]
        best = None
        for i1 in c1:
            j = c2[c2 > i1 + 5]
            if wtarget is not None:
                j = j[np.abs(x[j] - x[i1] - wtarget) <= params["widthTol"]]
            if len(j) == 0:
                continue
            nin = j - i1
            sin = cs[j] - cs[i1]
            sin2 = cs2[j] - cs2[i1]
            nout = N - nin
            sout = tot - sin
            sout2 = tot2 - sin2
            background = sout2 - sout**2 / nout
            mean = sout / nout
            if balanced and i1 > 0:
                left = cs2[i1] - cs[i1]**2 / i1
                right = tot2 - cs2[j] - (tot - cs[j])**2 / (N - j)
                background = (left / i1 + right / (N - j)) * nout / 2
                mean = (cs[i1] / i1 + (tot - cs[j]) / (N - j)) / 2
            sse = (sin2 - sin**2 / nin) + background
            k = np.argmin(sse)
            if best is None or sse[k] < best[0]:
                mi, mo = sin[k] / nin[k], mean[k]
                best = (sse[k], x[i1] - st / 2 + st, x[j[k]] - st / 2, mi, mo, np.sqrt(sse[k] / N))
        if best is None:
            return None
        sse, e1, e2, mi, mo, rs = best
        return dict(e1=e1, e2=e2, contrast=(mi - mo) / (rs + 1e-6))

    def profiles(cx, cy, uv, vv, L, Wd):
        us, vs, img, light, excess = sample_profiles(cx, cy, uv, vv, L, Wd)
        cu = np.abs(us) <= 0.3 * L
        cv = np.abs(vs) <= 0.3 * Wd
        Pv = ndimage.gaussian_filter1d(img[:, cu].mean(1), 0.03 / st)
        dark_cut = max(36, 0.62 * np.median(light[cv]))
        finite = excess[cv][np.isfinite(excess[cv])]
        green_cut = min(0.12, 0.5 * np.median(finite)) if len(finite) else 0
        soil = img[(light >= dark_cut) & (excess < green_cut)]
        alley = np.median(soil) if len(soil) else np.quantile(img, 0.25)
        shaded = (light < dark_cut) & (~np.isfinite(excess) | (excess < green_cut))
        Pu = ndimage.gaussian_filter1d(np.where(shaded, alley, img)[cv].mean(0), 0.03 / st)
        return us, vs, Pu, Pv

    # Match the bounded Trace-style histogram on the metric analysis grid.
    stride = max(1, int(np.ceil(valid.size / 65536)))
    select = np.flatnonzero(valid.ravel()[::stride]) * stride
    red, green, blue = [band.ravel()[select].astype(float) for band in (r, g, b)]
    sample = (2 * green - red - blue) / (red + green + blue)
    cut = 0.1
    if sample.size and sample.max() > sample.min():
        low, high = sample.min(), sample.max()
        bins = np.floor(127 * (sample - low) / (high - low) + 0.5).astype(int)
        counts = np.bincount(bins, minlength=128)
        count = np.cumsum(counts)
        total = np.cumsum(counts * np.arange(128))
        rest = sample.size - count
        with np.errstate(divide="ignore", invalid="ignore"):
            score = count * rest * (total / count - (total[-1] - total) / rest) ** 2
        cut = low + np.nanargmax(score) * (high - low) / 127
    threshold = max(0.015, 0.85 * cut)

    def green_shift(rec, along, prior):
        length, width = rec["L"], rec["Wd"]
        half = (length if along else width) / 2
        limit = min(params["clampU" if along else "clampV"], half)
        step = max(0.02, res, half / 2048)
        if half < 5 * step or limit <= 0:
            return None
        radius = max(2, min(int(0.16 / step + 0.5), int(half / step / 2)))
        tolerance = min(params["widthTol"], half * 0.65)
        window = limit + min(tolerance, params["edgeWin"])
        n = int(np.ceil((half + window) / step)) + radius + 8
        distances = np.arange(-n, n + 1) * step
        lanes = 9 if along else 25
        d, offset = np.meshgrid(distances, 0.6 * (np.arange(lanes) / (lanes - 1) - 0.5))
        u, v = (d, offset * width) if along else (offset * length, d)
        cx, cy = rec["origin"]
        col = np.floor((cx + u * rec["ux"] - v * rec["uy"] - minx) / res).astype(int)
        row = np.floor((maxy - (cy + u * rec["uy"] + v * rec["ux"])) / res).astype(int)
        k = (row.clip(0, H - 1), col.clip(0, W - 1))
        good = (row >= 0) & (row < H) & (col >= 0) & (col < W) & valid[k]
        excess = 2 * g[k] - r[k] - b[k]
        plants = good & (r[k] < 0.95 * g[k]) & (b[k] < 0.95 * g[k]) & (excess > 20) & (excess >= threshold * s[k])
        count = good.sum(0)
        fraction = np.where(count >= 0.75 * lanes, plants.sum(0) / np.maximum(1, count), np.nan)
        body = fraction[(np.abs(distances) <= 0.6 * half) & np.isfinite(fraction)]
        if body.size * step < 0.9 * half or np.median(body) < 0.25:
            return None
        cover = np.median(body)
        profile = ndimage.gaussian_filter1d(fraction, min(0.04 / step, radius / 3))

        def edge(side):
            best, score = np.nan, 0
            offsets = side * np.arange(1, radius + 1)
            for i in np.flatnonzero(np.abs(distances - side * half) <= window):
                inner, outer = profile[i - offsets].mean(), profile[i + offsets].mean()
                if inner >= 0.55 * cover and outer <= 0.5 * cover and inner - outer > score:
                    best, score = distances[i], inner - outer
            return best, score

        left, a = edge(-1)
        right, b_score = edge(1)
        centre = (left + right) / 2
        if not np.isfinite(centre) or abs(right - left - 2 * half) > 2 * tolerance or abs(centre) > limit + 1e-9:
            return None
        agrees = prior is not None and abs(prior - centre) <= params["nbTol"]
        if min(a, b_score) < max(0.15 if agrees else 0.22, 0.35 * cover):
            return None
        if abs(centre) <= step:
            return 0.0
        end, direction = int(half / step), int(np.sign(centre))
        gain = sum(fraction[n + direction * (end + j)] - fraction[n - direction * (end + 1 - j)]
                   for j in range(1, int(abs(centre) / step + 0.5) + 1))
        return centre if gain >= 0 else None

    def strip_centre(rec):
        length, width = rec["L"], rec["Wd"]
        half = width / 2
        limit = min(params["clampV"], half)
        step = max(res, 0.015, half / 128)
        if length < 3 * width or half < 5 * step or limit <= 0:
            return None
        end = int(half / step)
        n = int(np.ceil((half + limit) / step)) + 3
        sections = []
        cx, cy = rec["origin"]
        for section in range(-5, 6):
            u = (section * 0.08 + np.arange(-2, 3)[:, None] * 0.015) * length
            v = np.arange(-n, n + 1) * step
            col = np.floor((cx + u * rec["ux"] - v * rec["uy"] - minx) / res).astype(int)
            row = np.floor((maxy - (cy + u * rec["uy"] + v * rec["ux"])) / res).astype(int)
            k = (row.clip(0, H - 1), col.clip(0, W - 1))
            good = (row >= 0) & (row < H) & (col >= 0) & (col < W) & valid[k]
            if np.any(good.sum(0) < 4):
                continue
            excess = 2 * g[k] - r[k] - b[k]
            counts = (good & (r[k] < 0.95 * g[k]) & (b[k] < 0.95 * g[k]) &
                      (excess > 20) & (excess >= threshold * s[k])).sum(0)
            band = counts >= 2
            band[1:-1] |= band[:-2] & band[2:]
            edges = np.flatnonzero(np.diff(np.r_[False, band, False]))
            centres = []
            for start, stop in edges.reshape(-1, 2):
                span = (stop - start) * step
                mid = ((start + stop - 1) / 2 - n) * step
                if start == 0 or stop > 2 * n or not max(3 * step, 0.12 * width) <= span <= 1.5 * width:
                    continue
                if abs(mid) <= min(half, limit + 0.2 * width):
                    centres.append(mid)
            if len(centres) == 1:
                sections.append((section, centres[0], counts))
        if len(sections) < 6:
            return None
        middle = np.median([q[1] for q in sections])
        support = [q for q in sections if abs(q[1] - middle) <= max(2 * step, 0.15 * width)]
        if (len(support) < max(6, 0.7 * len(sections)) or
                sum(q[0] < 0 for q in support) < 2 or sum(q[0] > 0 for q in support) < 2):
            return None
        move = np.clip(np.median([q[1] for q in support]), -limit, limit)
        if abs(move) <= step:
            return 0.0
        direction = int(np.sign(move))
        gain = sum(counts[n + direction * (end + j)] - counts[n - direction * (end + 1 - j)]
                   for _, _, counts in sections for j in range(1, int(abs(move) / step + 0.5) + 1))
        improved = sum(abs(mid - move) < abs(mid) for _, mid, _ in sections)
        return move if gain >= 0 and improved > len(sections) / 2 else None

    recs = []
    prof = {}
    for p in plots:
        gm = translate(p["geom"], *s1[p["i"]])
        c = gm.centroid
        uv, L, Wd = axes(gm)
        vv = np.array([-uv[1], uv[0]])
        us, vs, Pu, Pv = profiles(c.x, c.y, uv, vv, L, Wd)
        cols = [q["col"] for q in plots if q["row"] == p["row"]]
        edge_u = len(cols) > 1 and p["col"] in (min(cols), max(cols))
        edge_v = len(rows) > 1 and p["row"] in (rows[0], rows[-1])
        fv = stepfit(vs, Pv, -Wd / 2, Wd / 2, balanced=edge_v)
        fu = stepfit(us, Pu, -L / 2, L / 2, balanced=edge_u)
        prof[p["i"]] = (us, vs, Pu, Pv, uv, vv, L, Wd, edge_u, edge_v)
        recs.append(dict(origin=p["geom"].centroid.coords[0], flag="", i=p["i"], row=p["row"], col=p["col"], id=p["id"], L=L, Wd=Wd, ux=uv[0], uy=uv[1],
                         wv0=(fv["e2"] - fv["e1"]) if fv else np.nan, wu0=(fu["e2"] - fu["e1"]) if fu else np.nan))
    # row medians
    by_row = {}
    for rec in recs:
        by_row.setdefault(rec["row"], []).append(rec)
    for recs_r in by_row.values():
        bw = np.nanmedian([r["wv0"] for r in recs_r])
        bl = np.nanmedian([r["wu0"] for r in recs_r])
        for member in recs_r:
            member["bw_row"] = bw
            member["bl_row"] = bl
    out = []
    for rec in recs:
        i = rec["i"]
        us, vs, Pu, Pv, uv, vv, L, Wd, edge_u, edge_v = prof[i]
        bw, bl = rec["bw_row"], rec["bl_row"]
        fv = stepfit(vs, Pv, -bw / 2, bw / 2, bw, edge_v) if np.isfinite(bw) else None
        fu = stepfit(us, Pu, -bl / 2, bl / 2, bl, edge_u) if np.isfinite(bl) else None
        if fv is None or fu is None:
            fv = fv or stepfit(vs, Pv, -Wd / 2, Wd / 2, balanced=edge_v)
            fu = fu or stepfit(us, Pu, -L / 2, L / 2, balanced=edge_u)
        rec["fu"] = fu
        rec["fv"] = fv
        rec["u_e1"] = fu["e1"] if fu else np.nan
        rec["u_e2"] = fu["e2"] if fu else np.nan
        rec["v_e1"] = fv["e1"] if fv else np.nan
        rec["v_e2"] = fv["e2"] if fv else np.nan
        rec["u_contrast"] = fu["contrast"] if fu else np.nan
        rec["v_contrast"] = fv["contrast"] if fv else np.nan
        rec["bl"] = rec["u_e2"] - rec["u_e1"]
        rec["bw"] = rec["v_e2"] - rec["v_e1"]
        rec["du_raw"] = (rec["u_e1"] + rec["u_e2"]) / 2
        rec["dv_raw"] = (rec["v_e1"] + rec["v_e2"]) / 2
    for ax, wcol, tcol in (("u", "bl", "bl_row"), ("v", "bw", "bw_row")):
        for rec in recs:
            dx, dy = s1[rec["i"]]
            base = dx * rec["ux"] + dy * rec["uy"] if ax == "u" else -dx * rec["uy"] + dy * rec["ux"]
            ok = rec[f"{ax}_contrast"] > params["minContrast"] and abs(rec[wcol] - rec[tcol]) <= params["widthTol"]
            value = strip_centre(rec) if ax == "v" else None
            if ax == "v":
                rec["strip_supported"] = value is not None
            if value is None:
                value = green_shift(rec, ax == "u", base + rec[f"d{ax}_raw"] if ok else None)
            rec[f"d{ax}"] = value if value is not None else 0.0
            rec[f"acc_{ax}"] = value is not None
            if value is None:
                rec["flag"] += f"{ax}_weak;"
    for ax in ("u", "v"):
        for group in by_row.values():
            peers = [item.copy() for item in group if item[f"acc_{ax}"]]
            for rec in group:
                if ax == "v" and rec["strip_supported"]:
                    continue
                others = [p for p in peers if p["i"] != rec["i"]]
                others.sort(key=lambda p: abs(p["col"] - rec["col"]))
                value = rec[f"d{ax}"]
                if value and len(others) >= 2 and abs(value - np.median([p[f"d{ax}"] for p in others[:4]])) > params["nbTol"]:
                    rec[f"d{ax}"] = 0
                    rec["flag"] += f"{ax}_nb_outlier;"
    results = []
    for rec in recs:
        dx = rec["du"] * rec["ux"] - rec["dv"] * rec["uy"]
        dy = rec["du"] * rec["uy"] + rec["dv"] * rec["ux"]
        results.append(dict(id=rec["id"], dx=dx, dy=dy, shift_m=float(np.hypot(dx, dy)), flag=rec["flag"].rstrip(";") or "ok", method=method))
    return results, method


def athalassa(path: Path):
    import rasterio
    from rasterio.warp import transform_geom
    root = Path("public/sample")
    with rasterio.open(root / "mosaic.tif") as image:
        W, H = image.width // 4, image.height // 4
        minx, _, _, maxy = image.bounds
        res = image.width * image.res[0] / W
        r, g, b = image.read(out_shape=(3, H, W)).astype(np.float32)
        features = json.loads((root / "plots.geojson").read_text())["features"]
        geoms = [shape(transform_geom("EPSG:4326", image.crs, f["geometry"])) for f in features]
    with rasterio.open(root / "surface.tif") as image:
        z = image.read(1, out_shape=(H, W))
    with rasterio.open(root / "terrain.tif") as image:
        dtm = image.read(1, out_shape=(H, W))
    # Compare the six source outlines nearest the centre of the crop.
    cx, cy = minx + W * res / 2, maxy - H * res / 2
    central = sorted(range(len(geoms)), key=lambda i:
                     (geoms[i].centroid.x - cx)**2 + (geoms[i].centroid.y - cy)**2)[:6]
    plots = []
    for i, index in enumerate(central):
        gm = geoms[index]
        plots.append(dict(i=i, id=str(features[index]["properties"]["plot_id"]),
                          row=1, col=i+1, geom=gm, ring=list(gm.exterior.coords)[:-1]))
    params = dict(search=1.5, ring=0.3, expand=0.6, edgeWin=0.4, widthTol=0.25, minContrast=1.5, clampU=0.5, clampV=0.3, nbTol=0.15)
    # This numerical comparison uses rasterio to match the reference rasterization.
    try:
        import rasterio  # noqa: F401
    except ImportError:
        raise SystemExit("rasterio is required for the reference rasterize")
    out, method = run(r, g, b, z.astype(np.float32), dtm.astype(np.float32), plots, res, minx, maxy, params)
    path.mkdir(parents=True, exist_ok=True)
    for name, arr in (("r", r), ("g", g), ("b", b), ("z", z.astype(np.float32)), ("dtm", dtm.astype(np.float32))):
        arr.astype(np.float32).tofile(path / f"{name}.f32")
    meta = dict(H=H, W=W, res=res, minx=minx, maxy=maxy, method=method,
                plots=[dict(id=p["id"], row=p["row"], col=p["col"], ring=p["ring"]) for p in plots],
                results=out, params=params)
    (path / "case.json").write_text(json.dumps(meta))
    print(method)
    for row in out:
        print(f"{row['id']} {row['dx']:+.4f} {row['dy']:+.4f} {row['flag']}")


if __name__ == "__main__":
    athalassa(Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/v3-case"))
