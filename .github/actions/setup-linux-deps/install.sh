#!/usr/bin/env bash
# Installs the Tauri v2 Linux build dependencies on a GitHub-hosted Ubuntu
# runner. Called by action.yml; EXTRA_PACKAGES adds job-specific packages.
#
# Some ubuntu-26.04 runner VMs (image 20261207.23.1) boot without any Ubuntu
# archive source: `apt-get update` only fetches packages.microsoft.com and
# `apt-get install` then fails with "Unable to locate package". This script
# detects that state, adds the default archive sources itself, and fails with
# a clear error if the archive is still not available.
set -euo pipefail

packages=(
  build-essential
  file
  wget
  libssl-dev
  pkg-config
  libgtk-3-dev
  libwebkit2gtk-4.1-dev
  libjavascriptcoregtk-4.1-dev
  libsoup-3.0-dev
  librsvg2-dev
  libxdo-dev
)
# Whitespace- or newline-separated; `read -d ''` returns 1 at end of input.
read -r -d '' -a extra_packages <<<"${EXTRA_PACKAGES:-}" || true
packages+=("${extra_packages[@]}")

apt_update() {
  local attempt
  # Strict attempts: retry individual downloads and treat any failed index
  # fetch as a failure instead of silently continuing with stale or
  # missing lists (Error-Mode is ignored by apt versions that predate it).
  for attempt in 1 2 3; do
    if sudo apt-get -o Acquire::Retries=5 -o APT::Update::Error-Mode=any update; then
      return 0
    fi
    if [ "$attempt" -lt 3 ]; then
      echo "::warning::apt-get update failed (attempt $attempt/3); retrying in 15s."
      sleep 15
    fi
  done
  # An outage of a source we don't need (packages.microsoft.com, a PPA)
  # must not fail the job: accept partial indexes. Whether the Ubuntu
  # archive itself made it is checked separately (has_ubuntu_archive).
  echo "::warning::apt-get update failed 3 times; continuing with the indexes that did download."
  sudo apt-get -o Acquire::Retries=5 update || true
}

# True once an index from the Ubuntu archive is known to apt. Process
# substitution instead of a pipe: `grep -q` exits early, and under pipefail
# the resulting SIGPIPE in apt-cache would turn a match into a failure.
has_ubuntu_archive() {
  grep -q 'o=Ubuntu,' < <(apt-cache policy)
}

show_sources() {
  echo "Configured apt sources:"
  grep -rhsE '^[[:space:]]*(deb |URIs:|Suites:|Enabled:)' \
    /etc/apt/sources.list /etc/apt/sources.list.d/ || echo "  (none)"
}

add_default_sources() {
  local codename arch archive security keyring='' candidate
  # shellcheck source=/dev/null
  codename="$(. /etc/os-release && echo "${VERSION_CODENAME:?}")"
  arch="$(dpkg --print-architecture)"
  case "$arch" in
    amd64 | i386)
      archive='http://azure.archive.ubuntu.com/ubuntu/'
      security='http://security.ubuntu.com/ubuntu/'
      ;;
    *)
      archive='http://ports.ubuntu.com/ubuntu-ports/'
      security="$archive"
      ;;
  esac
  for candidate in /usr/share/keyrings/ubuntu-archive-keyring.gpg \
    /usr/share/keyrings/ubuntu-archive-keyring.pgp; do
    if [ -f "$candidate" ]; then
      keyring="Signed-By: $candidate"
      break
    fi
  done

  echo "::warning::No Ubuntu archive source on this runner; adding the default $codename sources ($archive)."
  sudo tee /etc/apt/sources.list.d/collier-ubuntu.sources >/dev/null <<EOF
Types: deb
URIs: $archive
Suites: $codename $codename-updates $codename-backports
Components: main restricted universe multiverse
$keyring

Types: deb
URIs: $security
Suites: $codename-security
Components: main restricted universe multiverse
$keyring
EOF
}

apt_update
if ! has_ubuntu_archive; then
  show_sources
  add_default_sources
  apt_update
  if ! has_ubuntu_archive; then
    show_sources
    echo "::error::The Ubuntu package archive is still unavailable after adding the default sources."
    exit 1
  fi
fi

# Keep the downloaded .deb files in APT_ARCHIVES (cached by action.yml)
# so the next run installs from disk instead of the mirror. Root owns
# the files apt writes; they stay world-readable for the cache upload.
archive_opts=()
if [ -n "${APT_ARCHIVES:-}" ]; then
  archives="${APT_ARCHIVES/#\~/$HOME}"
  mkdir -p "$archives/partial"
  cached=$(find "$archives" -maxdepth 1 -name '*.deb' | wc -l)
  echo "apt archive cache: $archives ($cached cached packages)"
  archive_opts=(-o "Dir::Cache::Archives=$archives")
fi

sudo DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=5 \
  "${archive_opts[@]}" install -y "${packages[@]}"
# Drop debs a newer runner image no longer needs, so the cache doesn't
# grow with every image update.
# Hand the directory back to the runner user: apt leaves a root-only
# lock file and partial/ behind, which made the cache upload's tar fail.
if [ -n "${APT_ARCHIVES:-}" ]; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get "${archive_opts[@]}" autoclean -y >/dev/null || true
  sudo rm -rf "$archives/lock" "$archives/partial"
  sudo chown -R "$(id -u):$(id -g)" "$archives"
fi
