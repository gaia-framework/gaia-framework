#!/bin/bash
set -euo pipefail
umask 077

# Only prepares a public Ubuntu image in an empty, explicitly mounted output directory.
# It never contacts a hypervisor or modifies a host disk/VM/network configuration.
release_date="${1:?Provide the immutable Ubuntu Noble release date, YYYYMMDD}"
[[ "$release_date" =~ ^20[0-9]{6}$ ]] || { echo 'Invalid release date' >&2; exit 2; }
[[ -d /output && -z "$(find /output -mindepth 1 -maxdepth 1 -print -quit)" ]] || { echo 'Output must be an empty dedicated directory' >&2; exit 2; }
base_url="https://cloud-images.ubuntu.com/releases/noble/release-${release_date}"
image='ubuntu-24.04-server-cloudimg-amd64.img'
# The release tree preserves the official Ubuntu filename in its signed checksum list.
curl_args=(--fail --show-error --location --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 15 --max-time 900)
curl "${curl_args[@]}" "$base_url/SHA256SUMS" -o SHA256SUMS
curl "${curl_args[@]}" "$base_url/SHA256SUMS.gpg" -o SHA256SUMS.gpg
gpgv --keyring /usr/share/keyrings/ubuntu-cloudimage-keyring.gpg SHA256SUMS.gpg SHA256SUMS > signature.log 2>&1
awk -v name="$image" '$2 == "*"name || $2 == name {print}' SHA256SUMS > selected-checksum.txt
[[ "$(wc -l < selected-checksum.txt)" -eq 1 ]] || { echo 'Expected image is not uniquely present in the authenticated manifest' >&2; exit 3; }
curl "${curl_args[@]}" "$base_url/$image" -o "$image"
sha256sum --check --strict selected-checksum.txt > checksum.log
qemu-img info --output=json "$image" > source-info.json
qemu-img check -f qcow2 "$image" > source-check.log
qemu-img convert -f qcow2 -O vhdx -o subformat=dynamic "$image" ubuntu-24.04-amd64.vhdx
qemu-img compare -f qcow2 -F vhdx "$image" ubuntu-24.04-amd64.vhdx > converted-compare.log
qemu-img info --output=json ubuntu-24.04-amd64.vhdx > converted-info.json
sha256sum "$image" ubuntu-24.04-amd64.vhdx > image-sha256.txt
dpkg-query -W -f='${Package} ${Version}\n' qemu-utils cloud-image-utils ubuntu-cloudimage-keyring > tools-versions.txt
printf '%s\n' "$base_url" > origin.txt
printf '%s\n' 'VERIFIED_IMAGE_ONLY_NOT_BOOTED' > result.txt
