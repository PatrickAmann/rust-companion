#!/usr/bin/env bash
# Installs or updates rust-companion from a release tarball (as root).
#   install.sh                     latest version from the GitHub releases
#   install.sh --version <x.y.z>   exactly this version
#   install.sh <file.tar.gz>       local file (a <file>.sha256 next to it is verified)
# Variables: RC_INSTALL_ROOT, RC_SYSTEMCTL, RC_RELEASE_URL, RC_NODE (see deploy/README.md).
set -Eeuo pipefail
# System directories go last: a Node 20 in /usr/bin must not displace the user's Node.
PATH=$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

root=${RC_INSTALL_ROOT:-}
systemctl_cmd=${RC_SYSTEMCTL:-systemctl}
release_url=${RC_RELEASE_URL:-https://github.com/PatrickAmann/rust-companion/releases}
node_bin=${RC_NODE:-$(command -v node || true)}
app="$root/opt/rust-companion"
etc_dir="$root/etc/rust-companion"
data_dir="$root/var/lib/rust-companion"
unit="$root/etc/systemd/system/rust-companion@.service"
readme="https://github.com/PatrickAmann/rust-companion/blob/main/deploy/README.md"
version_re='^[0-9]+\.[0-9]+\.[0-9]+([-+.][0-9A-Za-z.-]+)?$'

die() {
  echo "install.sh: $*" >&2
  exit 1
}
usage() {
  echo "usage: install.sh [--version <x.y.z> | <file.tar.gz>]" >&2
  exit 2
}
trap 'die "aborted (line $LINENO)"' ERR

version=""
file=""
case $# in
  0) ;;
  1) case $1 in
    -*) usage ;;
    *) file=$1 ;;
    esac ;;
  2) [[ $1 == --version ]] || usage; version=$2 ;;
  *) usage ;;
esac
[[ -z $version || $version =~ $version_re ]] || usage

if [[ -z $root ]]; then
  [[ $(id -u) -eq 0 ]] || die "must run as root"
  command -v "$systemctl_cmd" >/dev/null || die "systemd (systemctl) not found"
fi

# One installer at a time (the lock is released when the process exits).
mkdir -p "$root/opt"
exec 9>"$root/opt/.rust-companion.lock"
flock -n 9 || die "another install is running"

# Puts the previous installation back if an abort happened between the two renames of the swap.
restore_old() {
  if [[ -e $app.old && ! -e $app ]]; then mv "$app.old" "$app"; fi
}
tmp=""
cleanup() {
  rm -rf "$tmp" "$app.new" "$unit.new"
  restore_old || true
}
trap cleanup EXIT

# The scratch directory lives next to $app: installing is then a rename, not a copy
# (/tmp can be a tmpfs on another filesystem).
restore_old
rm -rf "$root"/opt/.rust-companion.*/ # leftovers of a killed run
tmp=$(mktemp -d "$root/opt/.rust-companion.XXXXXX")

net_opts=()
# Only curl can restrict redirects to https (wget --https-only works for recursive downloads only).
if [[ $release_url == https://* ]] && command -v curl >/dev/null; then
  net_opts=(--proto '=https' --proto-redir '=https')
fi

fetch() { # <url> <target>
  if command -v curl >/dev/null; then
    curl -fsSL --retry 2 "${net_opts[@]}" -o "$2" "$1" || die "download failed: $1"
  elif command -v wget >/dev/null; then
    wget -q "${net_opts[@]}" -O "$2" "$1" || die "download failed: $1"
  else
    die "neither curl nor wget found"
  fi
}

latest_version() { # follows $release_url/latest to .../tag/v<version>
  local final=""
  if command -v curl >/dev/null; then
    final=$(curl -fsSLI "${net_opts[@]}" -o /dev/null -w '%{url_effective}' "$release_url/latest") || die "cannot determine the latest version"
  elif command -v wget >/dev/null; then
    final=$(wget -q --spider -S --max-redirect=0 "${net_opts[@]}" "$release_url/latest" 2>&1 | sed -n 's/^ *[Ll]ocation: *//p' | tr -d '\r' | tail -n 1 || true)
  else
    die "neither curl nor wget found"
  fi
  final=${final##*/v}
  [[ $final =~ $version_re ]] || die "cannot determine the latest version"
  echo "$final"
}

verify() { # <tarball> <sha256-file>: compares the hash only
  local expected actual
  expected=$(awk '{print $1; exit}' "$2")
  actual=$(sha256sum "$1" | awk '{print $1}')
  [[ -n $expected && $expected == "$actual" ]] || die "SHA-256 checksum mismatch: $1"
}

if [[ -n $file ]]; then
  [[ -f $file ]] || die "file not found: $file"
  tarball=$file
  if [[ -f $file.sha256 ]]; then
    verify "$file" "$file.sha256"
  else
    echo "install.sh: note: $file.sha256 not found, checksum not verified" >&2
  fi
else
  [[ -n $version ]] || version=$(latest_version) || exit 1
  asset="rust-companion-$version-linux-x64.tar.gz"
  tarball="$tmp/$asset"
  fetch "$release_url/download/v$version/$asset" "$tarball"
  fetch "$release_url/download/v$version/$asset.sha256" "$tarball.sha256"
  verify "$tarball" "$tarball.sha256"
fi

mkdir "$tmp/x"
tar -xzf "$tarball" -C "$tmp/x" --no-same-owner || die "cannot extract tarball: $tarball"
cands=("$tmp"/x/*/)
[[ ${#cands[@]} -eq 1 ]] || die "unexpected tarball content"
pkg=${cands[0]%/}
for f in VERSION NODE_MAJOR dist/main.js deploy/rust-companion@.service; do
  [[ -f $pkg/$f ]] || die "tarball incomplete: $f missing"
done
new_version=$(<"$pkg/VERSION")
need_major=$(<"$pkg/NODE_MAJOR")

[[ -n $node_bin && -x $node_bin ]] || die "Node $need_major not found, see $readme"
[[ $node_bin =~ ^/[A-Za-z0-9/._+-]+$ ]] || die "Node path must be absolute and may only contain A-Z a-z 0-9 / . _ + -: $node_bin"
real=$(readlink -f "$node_bin")
case $real in
  /home/* | /root/* | /run/user/*) die "Node at $real is not reachable for the service (ProtectHome=true); install Node outside /home, /root and /run/user, see $readme" ;;
  /tmp/* | /var/tmp/*) die "Node at $real is not reachable for the service (PrivateTmp=true); install Node outside /tmp and /var/tmp, see $readme" ;;
  *) ;;
esac

# The service user must exist before the version check: the check runs as that user.
if [[ -z $root ]]; then
  if ! id rust-companion >/dev/null 2>&1; then
    useradd --system --home-dir /var/lib/rust-companion --no-create-home --shell /usr/sbin/nologin rust-companion
  fi
  have=$(runuser -u rust-companion -- "$node_bin" -p process.versions.node) || die "Node is not executable by user rust-companion: $node_bin"
else
  have=$("$node_bin" -p process.versions.node) || die "Node is not executable: $node_bin"
fi
[[ ${have%%.*} == "$need_major" ]] || die "found Node $have, major version $need_major is required, see $readme"

# From here on, the installation is changed.
if [[ ! -d $etc_dir ]]; then
  install -d -m 0700 "$etc_dir"
fi
if [[ ! -d $data_dir ]]; then
  install -d -m 0700 "$data_dir"
  [[ -n $root ]] || chown rust-companion:rust-companion "$data_dir"
fi

mkdir -p "$(dirname "$unit")"
rm -rf "$app.new" "$app.old"
mv "$pkg" "$app.new"
chmod -R u=rwX,go=rX "$app.new"
if [[ -e $app ]]; then mv "$app" "$app.old"; fi
mv "$app.new" "$app"
rm -rf "$app.old"

while IFS= read -r line || [[ -n $line ]]; do
  if [[ $line == ExecStart=@NODE@\ * ]]; then line="ExecStart=$node_bin ${line#ExecStart=@NODE@ }"; fi
  printf '%s\n' "$line"
done <"$app/deploy/rust-companion@.service" >"$unit.new"
chmod 0644 "$unit.new"
mv "$unit.new" "$unit"

# A drop-in with its own ExecStart keeps the old Node in use. Point it out, never delete it.
shopt -s nullglob
for dropin in "$root"/etc/systemd/system/rust-companion@*.service.d/*.conf; do
  if grep -q '^ExecStart=' "$dropin"; then
    echo "install.sh: note: $dropin overrides ExecStart; remove it to use $node_bin" >&2
  fi
done

"$systemctl_cmd" daemon-reload
restarted=()
failed=()
while read -r svc _; do
  [[ $svc == rust-companion@*.service ]] || continue
  instance=${svc#rust-companion@}
  instance=${instance%.service}
  if "$systemctl_cmd" restart "$svc"; then restarted+=("$instance"); else failed+=("$instance"); fi
done < <("$systemctl_cmd" list-units --type=service --state=running --plain --no-legend 'rust-companion@*.service')

echo "rust-companion $new_version installed to /opt/rust-companion (Node $have, $node_bin)"
if [[ ${#restarted[@]} -gt 0 ]]; then
  echo "Restarted: ${restarted[*]}"
else
  echo "No running instances restarted"
fi
[[ ${#failed[@]} -eq 0 ]] || die "restart failed for: ${failed[*]}"
