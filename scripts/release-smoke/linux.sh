#!/usr/bin/env bash
# Smoke test of a packaged Linux build, the way a user would run it.
#
#   linux.sh deb <file.deb>
#   linux.sh appimage <file.AppImage>
#
# deb: `apt-get install` resolves the package's declared dependencies on a
# clean runner (a missing Depends shows up here), then the installed binary
# is started and the package removed again. AppImage: run directly
# (extract-and-run, so no FUSE is needed).
#
# Passes when the app opens a window titled "Collier" within 60 s and is
# still running 10 s later. A screenshot and the app output land in
# $SMOKE_OUT for the workflow artifact.
set -euo pipefail

kind=$1
file=$(realpath "$2")
out=${SMOKE_OUT:-/tmp/collier-smoke}
mkdir -p "$out"
log="$out/app-$kind.log"

case "$kind" in
  deb)
    package=$(dpkg-deb -f "$file" Package)
    echo "Installing $package from $(basename "$file")"
    sudo apt-get install -y --no-install-recommends "$file"
    binary=$(dpkg -L "$package" | grep -E '^/usr/bin/[^/]+$' | head -n 1)
    if [ -z "$binary" ]; then
      echo "::error::The deb installs no binary under /usr/bin."
      dpkg -L "$package"
      exit 1
    fi
    if ! ls /usr/share/applications/*.desktop 2>/dev/null | xargs -r grep -l "Exec=.*$(basename "$binary")" >/dev/null; then
      echo "::error::The deb installs no .desktop entry for $binary."
      exit 1
    fi
    ;;
  appimage)
    chmod +x "$file"
    binary=$file
    export APPIMAGE_EXTRACT_AND_RUN=1
    ;;
  *)
    echo "Usage: linux.sh <deb|appimage> <file>" >&2
    exit 2
    ;;
esac

# Same headless WebKit settings as the E2E harness (.github/workflows/e2e.yml).
export WEBKIT_DISABLE_SANDBOX_THIS_PROCESS=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export GIO_USE_VFS=local
export NO_AT_BRIDGE=1
export LIBGL_ALWAYS_SOFTWARE=1

display=:99
Xvfb "$display" -screen 0 1280x800x24 -nolisten tcp &
xvfb_pid=$!
export DISPLAY=$display
for _ in $(seq 1 50); do
  xdpyinfo >/dev/null 2>&1 && break
  sleep 0.1
done

# Own process group, so stopping it also stops WebKit's helper processes.
setsid dbus-run-session -- "$binary" >"$log" 2>&1 &
app_pid=$!

cleanup() {
  kill -- "-$app_pid" 2>/dev/null || true
  kill "$xvfb_pid" 2>/dev/null || true
}
trap cleanup EXIT

fail() {
  echo "::error::$kind smoke test: $1"
  import -window root "$out/screen-$kind.png" 2>/dev/null || true
  echo "--- app output ---"
  tail -n 100 "$log" || true
  exit 1
}

window=''
for _ in $(seq 1 60); do
  kill -0 "$app_pid" 2>/dev/null || fail "the app exited during start-up."
  window=$(xdotool search --name '^Collier$' 2>/dev/null | head -n 1 || true)
  [ -n "$window" ] && break
  sleep 1
done
[ -n "$window" ] || fail 'no window titled "Collier" appeared within 60 s.'
echo "Window $window is open; checking that the app stays up."
sleep 10
kill -0 "$app_pid" 2>/dev/null || fail "the app exited after opening its window."
import -window root "$out/screen-$kind.png" 2>/dev/null || true

cleanup
trap - EXIT
if [ "$kind" = deb ]; then
  sudo apt-get remove -y "$package"
  [ ! -e "$binary" ] || fail "$binary is still there after apt-get remove."
fi
echo "$kind smoke test passed."
