#!/usr/bin/env python3
"""Compare candidate Rune screenshots against EffectWeb golden baselines.

Allows antialiasing differences along high-gradient edges while flagging any
interior fill, layout, color, or structural deviation.
"""
import argparse
import json
import sys
from pathlib import Path
from PIL import Image, ImageChops, ImageFilter


def compare_pair(golden_path: Path, candidate_path: Path, diff_out: Path | None = None):
    g = Image.open(golden_path).convert('RGB')
    c = Image.open(candidate_path).convert('RGB')
    if g.size != c.size:
        return {'status': 'size_mismatch', 'golden': g.size, 'candidate': c.size}

    w, h = g.size
    diff = ImageChops.difference(g, c)
    # Detect high-gradient edges in both images (2px dilation for AA fringes).
    g_edge = g.convert('L').filter(ImageFilter.FIND_EDGES).filter(ImageFilter.MaxFilter(5))
    c_edge = c.convert('L').filter(ImageFilter.FIND_EDGES).filter(ImageFilter.MaxFilter(5))

    gp = g.load()
    cp = c.load()
    ge = g_edge.load()
    ce = c_edge.load()

    total_err = 0
    interior_pixels = 0
    interior_err_sum = 0
    interior_bad = 0
    max_interior_err = 0

    diff_img = Image.new('RGB', (w, h), (0, 0, 0)) if diff_out else None
    dp = diff_img.load() if diff_img else None

    for y in range(h):
        for x in range(w):
            r1, g1, b1 = gp[x, y]
            r2, g2, b2 = cp[x, y]
            e = max(abs(r1 - r2), abs(g1 - g2), abs(b1 - b2))
            total_err += abs(r1 - r2) + abs(g1 - g2) + abs(b1 - b2)
            is_edge = ge[x, y] >= 18 or ce[x, y] >= 18
            if not is_edge:
                interior_pixels += 1
                interior_err_sum += e
                if e > max_interior_err:
                    max_interior_err = e
                if e > 6:
                    interior_bad += 1
                    if dp:
                        dp[x, y] = (255, 60, 60)
                elif dp and e > 0:
                    dp[x, y] = (40, 120, 40)
            elif dp and e > 16:
                dp[x, y] = (255, 200, 60)

    if diff_img and diff_out:
        diff_out.parent.mkdir(parents=True, exist_ok=True)
        diff_img.save(diff_out)

    mae = total_err / (w * h * 3)
    interior_bad_pct = (interior_bad * 100.0 / interior_pixels) if interior_pixels else 0.0
    return {
        'status': 'ok',
        'mae': round(mae, 3),
        'interior_bad_pct': round(interior_bad_pct, 3),
        'max_interior_err': max_interior_err,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('golden', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--diff-dir', type=Path, default=None)
    parser.add_argument('--max-interior-bad-pct', type=float, default=0.5)
    args = parser.parse_args()

    results = {}
    failed = []
    for g_file in sorted(args.golden.glob('*.png')):
        c_file = args.candidate / g_file.name
        if not c_file.is_file():
            results[g_file.name] = {'status': 'missing'}
            failed.append(g_file.name)
            continue
        diff_path = (args.diff_dir / g_file.name) if args.diff_dir else None
        res = compare_pair(g_file, c_file, diff_path)
        results[g_file.name] = res
        ok = res['status'] == 'ok' and res['interior_bad_pct'] <= args.max_interior_bad_pct
        flag = 'PASS' if ok else 'DIFF'
        if not ok:
            failed.append(g_file.name)
        print(f'{flag:4s} {g_file.name:36s} mae={res.get("mae","-"):>6} interior_bad={res.get("interior_bad_pct","-")}% max_int={res.get("max_interior_err","-")}')

    if args.diff_dir:
        (args.diff_dir / 'summary.json').write_text(json.dumps(results, indent=2))
    print(f'\nSummary: {len(results) - len(failed)}/{len(results)} within AA tolerance')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
