#!/usr/bin/env bash
# Installiert oder aktualisiert rust-companion aus einem Release-Tarball (als root).
#   install.sh                     neueste Version aus den GitHub-Releases
#   install.sh --version <x.y.z>   genau diese Version
#   install.sh <datei.tar.gz>      lokale Datei (liegt <datei>.sha256 daneben, wird sie geprüft)
# Test-Variablen: RC_INSTALL_ROOT, RC_SYSTEMCTL, RC_RELEASE_URL, RC_NODE (siehe deploy/README.md).
set -Eeuo pipefail

root=${RC_INSTALL_ROOT:-}
systemctl_cmd=${RC_SYSTEMCTL:-systemctl}
release_url=${RC_RELEASE_URL:-https://github.com/PatrickAmann/rust-companion/releases}
node_bin=${RC_NODE:-$(command -v node || true)}
app="$root/opt/rust-companion"
etc_dir="$root/etc/rust-companion"
data_dir="$root/var/lib/rust-companion"
unit="$root/etc/systemd/system/rust-companion@.service"
version_re='^[0-9]+\.[0-9]+\.[0-9]+([-+.][0-9A-Za-z.-]+)?$'

die() {
  echo "install.sh: $*" >&2
  exit 1
}
usage() {
  echo "Aufruf: install.sh [--version <x.y.z> | <datei.tar.gz>]" >&2
  exit 2
}
trap 'die "Abbruch (Zeile $LINENO)"' ERR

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
  [[ $(id -u) -eq 0 ]] || die "muss als root laufen"
  command -v "$systemctl_cmd" >/dev/null || die "systemd (systemctl) nicht gefunden"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() { # <url> <ziel>
  if command -v curl >/dev/null; then
    curl -fsSL --retry 2 -o "$2" "$1" || die "Download fehlgeschlagen: $1"
  elif command -v wget >/dev/null; then
    wget -q -O "$2" "$1" || die "Download fehlgeschlagen: $1"
  else
    die "weder curl noch wget gefunden"
  fi
}

latest_version() { # folgt $release_url/latest auf .../tag/v<version>
  local final=""
  if command -v curl >/dev/null; then
    final=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$release_url/latest") || die "neueste Version nicht ermittelbar"
  elif command -v wget >/dev/null; then
    final=$(wget -q --spider -S --max-redirect=0 "$release_url/latest" 2>&1 | sed -n 's/^ *[Ll]ocation: *//p' | tr -d '\r' | tail -n 1 || true)
  else
    die "weder curl noch wget gefunden"
  fi
  final=${final##*/v}
  [[ $final =~ $version_re ]] || die "neueste Version nicht ermittelbar"
  echo "$final"
}

verify() { # <tarball> <sha256-datei>: vergleicht nur den Hash
  local expected actual
  expected=$(awk '{print $1; exit}' "$2")
  actual=$(sha256sum "$1" | awk '{print $1}')
  [[ -n $expected && $expected == "$actual" ]] || die "SHA-256-Prüfsumme stimmt nicht: $1"
}

if [[ -n $file ]]; then
  [[ -f $file ]] || die "Datei nicht gefunden: $file"
  tarball=$file
  [[ ! -f $file.sha256 ]] || verify "$file" "$file.sha256"
else
  [[ -n $version ]] || version=$(latest_version)
  asset="rust-companion-$version-linux-x64.tar.gz"
  tarball="$tmp/$asset"
  fetch "$release_url/download/v$version/$asset" "$tarball"
  fetch "$release_url/download/v$version/$asset.sha256" "$tarball.sha256"
  verify "$tarball" "$tarball.sha256"
fi

mkdir "$tmp/x"
tar -xzf "$tarball" -C "$tmp/x" --no-same-owner || die "Tarball nicht entpackbar: $tarball"
cands=("$tmp"/x/*/)
[[ ${#cands[@]} -eq 1 ]] || die "unerwarteter Tarball-Inhalt"
pkg=${cands[0]%/}
for f in VERSION NODE_MAJOR dist/main.js deploy/rust-companion@.service; do
  [[ -f $pkg/$f ]] || die "Tarball unvollständig: $f fehlt"
done
new_version=$(<"$pkg/VERSION")
need_major=$(<"$pkg/NODE_MAJOR")

readme="deploy/README.md"
[[ -n $node_bin && -x $node_bin ]] || die "Node $need_major nicht gefunden, siehe $readme"
[[ $node_bin == /* && $node_bin != *[[:space:]]* ]] || die "Node-Pfad muss absolut sein und darf keine Leerzeichen enthalten: $node_bin"
have=$("$node_bin" -p process.versions.node) || die "Node nicht ausführbar: $node_bin"
[[ ${have%%.*} == "$need_major" ]] || die "Node $have gefunden, benötigt wird Hauptversion $need_major, siehe $readme"

# Ab hier wird installiert.
if [[ -z $root ]] && ! id rust-companion >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/rust-companion --no-create-home --shell /usr/sbin/nologin rust-companion
fi
if [[ ! -d $etc_dir ]]; then
  install -d -m 0700 "$etc_dir"
fi
if [[ ! -d $data_dir ]]; then
  install -d -m 0700 "$data_dir"
  [[ -n $root ]] || chown rust-companion:rust-companion "$data_dir"
fi

mkdir -p "$(dirname "$app")" "$(dirname "$unit")"
rm -rf "$app.new" "$app.old"
cp -a "$pkg" "$app.new"
chmod -R u=rwX,go=rX "$app.new"
if [[ -e $app ]]; then mv "$app" "$app.old"; fi
mv "$app.new" "$app"
rm -rf "$app.old"

while IFS= read -r line || [[ -n $line ]]; do
  if [[ $line == ExecStart=@NODE@\ * ]]; then line="ExecStart=$node_bin ${line#ExecStart=@NODE@ }"; fi
  printf '%s\n' "$line"
done <"$pkg/deploy/rust-companion@.service" >"$unit.new"
chmod 0644 "$unit.new"
mv "$unit.new" "$unit"

"$systemctl_cmd" daemon-reload
restarted=()
while read -r svc _; do
  [[ $svc == rust-companion@*.service ]] || continue
  "$systemctl_cmd" restart "$svc"
  svc=${svc#rust-companion@}
  restarted+=("${svc%.service}")
done < <("$systemctl_cmd" list-units --type=service --state=running --plain --no-legend 'rust-companion@*.service')

echo "rust-companion $new_version installiert nach /opt/rust-companion (Node $have, $node_bin)"
if [[ ${#restarted[@]} -gt 0 ]]; then
  echo "Neu gestartet: ${restarted[*]}"
else
  echo "Keine laufenden Instanzen neu gestartet"
fi
