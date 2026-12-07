#!/bin/sh
# Usage: run.sh <plan file> <output folder> [more PCSX-Redux options]
# Needs REDUX (the emulator binary) and REDUX_HOME (a scratch folder for its settings).
set -e
HERE=$(cd "$(dirname "$0")/.." && pwd)
BIOS=${BIOS:-$HERE/private/scph7502-bios-4.1E.bin}
DISC=${DISC:-$HERE/disc/soundscope-test.cue}
PLAN=$1; OUT=$2; shift 2
mkdir -p "$OUT" "$REDUX_HOME"
cd "$REDUX_HOME"
SESSION_PLAN="$PLAN" SESSION_OUT="$OUT" exec "$REDUX" -portable "$REDUX_HOME" -no-ui -testmode -stdout -lua_stdout \
    -interpreter -softgpu -2mb -bios "$BIOS" -iso "$DISC" -run "$@" -dofile "$HERE/tools/session.lua"
