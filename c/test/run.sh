#!/bin/sh
# Compares the C port (../vis, at full size) with the browser version in ../../web, frame by
# frame and pixel by pixel, with the test CD's sounds and the BIOS tables.
# It should say "84000 of 84000 frames identical". About 4 minutes; needs Node 22+ and cc, and the
# test CD (python3 -I tools/make_test_disc.py disc, from the repo's top folder).
set -e
cd "$(dirname "$0")"
V=../vis
OUT=${TMPDIR:-/tmp}/soundscope-compare
mkdir -p "$OUT"
cc -O2 -std=gnu11 -fwrapv -Wall -Wno-unused-function -DVIS_FULL_SIZE -I$V/include -I$V \
   $V/vis.c $V/vis_draw.c $V/vis_tap.c vis_compare.c -lm -o "$OUT/vis_compare"
node compare.mjs "$OUT/vis_compare" ../../web/src ../../disc/soundscope-test.bin \
     ../../disc/tracks.json ../../tables.json "$OUT"
