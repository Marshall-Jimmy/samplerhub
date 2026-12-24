#!/usr/bin/env python3
"""Pixel-exact comparison of two ui-visual-audit screenshot folders.

Usage:
  python scripts/bench/ui-pixel-diff.py <baseline_dir> <candidate_dir> [--write-diff <out_dir>]

Exit code 0 when every common screenshot is byte-for-byte identical in pixels.
"""
import sys
import os
from PIL import Image, ImageChops

def main():
    if len(sys.argv) < 3:
        print("Usage: ui-pixel-diff.py <baseline_dir> <candidate_dir> [--write-diff <out_dir>]")
        sys.exit(2)
    base_dir, cand_dir = sys.argv[1], sys.argv[2]
    write_diff = None
    if "--write-diff" in sys.argv:
        idx = sys.argv.index("--write-diff")
        if idx + 1 < len(sys.argv):
            write_diff = sys.argv[idx + 1]
            os.makedirs(write_diff, exist_ok=True)

    if not os.path.isdir(base_dir) or not os.path.isdir(cand_dir):
        print("Missing directory:", base_dir, cand_dir)
        sys.exit(2)

    base_files = sorted(f for f in os.listdir(base_dir) if f.endswith(".png"))
    cand_files = sorted(f for f in os.listdir(cand_dir) if f.endswith(".png"))
    missing = [f for f in base_files if f not in cand_files]
    extra = [f for f in cand_files if f not in base_files]

    total_diff_files = 0
    total_pixels = 0
    print(f"Comparing {len(base_files)} baseline shots against {len(cand_files)} candidate shots")
    if missing:
        print("MISSING in candidate:", missing)
    if extra:
        print("EXTRA in candidate:", extra)

    for name in base_files:
        if name not in cand_files:
            continue
        a = Image.open(os.path.join(base_dir, name)).convert("RGBA")
        b = Image.open(os.path.join(cand_dir, name)).convert("RGBA")
        if a.size != b.size:
            print(f"[SIZE] {name}: baseline {a.size} != candidate {b.size}")
            total_diff_files += 1
            continue
        diff = ImageChops.difference(a, b)
        bbox = diff.getbbox()
        if bbox is None:
            print(f"[OK]   {name}")
            continue
        # count differing pixels & max channel delta
        gray = diff.convert("L")
        hist = gray.histogram()
        differing = sum(hist[1:])
        max_delta = max(i for i, c in enumerate(hist) if c > 0)
        total_diff_files += 1
        total_pixels += differing
        print(f"[DIFF] {name}: {differing} px differ (max channel delta {max_delta}), bbox={bbox}")
        if write_diff:
            # amplified diff visual
            amp = diff.convert("RGB").point(lambda p: min(255, p * 8))
            amp.save(os.path.join(write_diff, name.replace(".png", ".diff.png")))

    print("---")
    if missing or extra:
        print("NOTE: file set mismatch")
    if total_diff_files == 0:
        print("RESULT: PIXEL IDENTICAL (0 differing screenshots)")
        sys.exit(0)
    else:
        print(f"RESULT: {total_diff_files} screenshot(s) differ ({total_pixels} differing pixels total)")
        sys.exit(1)

if __name__ == "__main__":
    main()
