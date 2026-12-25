#!/usr/bin/env bash
# Build the image that untrusted runs execute in.
#   scripts/build-worker-image.sh            from worker-image/Dockerfile (needs a registry)
#   scripts/build-worker-image.sh --offline  from this Linux host's own python3 and coreutils
set -euo pipefail
cd "$(dirname "$0")/.."
image="${WORKER_IMAGE:-aegis-worker:dev}"

if [[ "${1:-}" != "--offline" ]]; then
  exec docker build -t "$image" worker-image
fi

root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
mkdir -p "$root"/{usr/bin,usr/lib,usr/lib64,etc,tmp,proc,sys,dev,workspace}
ln -s usr/bin "$root/bin"; ln -s usr/lib "$root/lib"; ln -s usr/lib64 "$root/lib64"
cp -L /etc/os-release "$root/etc/os-release"
echo 'nobody:x:65534:65534:nobody:/tmp:/bin/sh' > "$root/etc/passwd"

python="$(readlink -f "$(command -v python3)")"
stdlib="$(python3 -c 'import sysconfig; print(sysconfig.get_path("stdlib"))')"
add_libs() { # copy the shared libraries a binary links to
  { ldd "$1" 2>/dev/null || true; } | grep -o '/[^ ]*' | while read -r lib; do
    [[ "$lib" == */lib*.so* || "$lib" == */ld-linux* ]] || continue
    mkdir -p "$root$(dirname "$lib")"; [[ -e "$root$lib" ]] || cp -L "$lib" "$root$lib"
  done
}
for tool in sh sed cat head cut uname sha256sum sleep ls env; do
  file="$(command -v "$tool")"; [[ -x "$file" ]] || continue
  cp -L "$file" "$root/usr/bin/$tool"; add_libs "$file"
done
mkdir -p "$root$(dirname "$python")" "$root$stdlib"
cp "$python" "$root$python"; add_libs "$python"
[[ -e "$root/usr/bin/python3" ]] || ln -s "$python" "$root/usr/bin/python3"
tar -C "$stdlib" --exclude=site-packages --exclude=dist-packages --exclude=test --exclude=__pycache__ --exclude='config-*' -cf - . | tar -C "$root$stdlib" -xf -
for module in "$stdlib"/lib-dynload/*.so; do add_libs "$module"; done
tar -C "$root" -cf - . | docker import --change 'WORKDIR /workspace' --change 'USER 65534:65534' - "$image" >/dev/null
docker image inspect --format "$image {{.Id}}" "$image"
