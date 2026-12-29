#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/check-whpx-guest.sh"

expect_status() {
  local want=$1 description=$2 actual=0 output
  shift 2
  output=$(check_shadow_stack "$@" 2>&1) || actual=$?
  if [[ $actual != "$want" || -z $output ]]; then
    printf '%s: expected %s, got %s (%s)\n' "$description" "$want" "$actual" "$output" >&2
    exit 1
  fi
  printf 'PASS %s\n' "$description"
}

flags="flags : xsave user_shstk ibt"
legacy="x86/fpu: x87 FPU will use FXSAVE"
incomplete="x86/fpu: Enabled xstate features 0x3, context size is 576 bytes"
complete="x86/fpu: Enabled xstate features 0x807, context size is 848 bytes"

expect_status 1 "Advertised with FXSAVE" "$flags" quiet "$legacy"
expect_status 1 "XSAVE without user CET" "$flags" quiet "$incomplete"
expect_status 1 "Parameter alone does not prove mitigation" "$flags" nousershstk "$legacy"
expect_status 1 "Boot warning despite CET" "$flags" quiet "x86/fpu: misordered xstate at 576
$complete"
expect_status 0 "User CET included" "$flags" quiet "$complete"
expect_status 0 "Guest workaround applied" "flags : ibt" "ro nousershstk" "$legacy"
expect_status 0 "No shadow stack support" "flags : sse" quiet "$legacy"
expect_status 2 "Missing early kernel output" "$flags" quiet ""
expect_status 2 "Unknown xstate format" "$flags" quiet "x86/fpu: Enabled xstate features unknown"
expect_status 2 "Partial hexadecimal value" "$flags" quiet "x86/fpu: Enabled xstate features 0x80?"
expect_status 1 "Tab-separated flags" $'flags\t: user_shstk\tibt' quiet "$legacy"

# Exercise the command's scope check without relying on the host that runs the tests.
uname() { echo "${arch:-x86_64}"; }
systemd-detect-virt() { echo "${hypervisor:-microsoft}"; }
cat() {
  case "$1" in
    /sys/class/dmi/id/sys_vendor) echo "$vendor" ;;
    /proc/cmdline) echo quiet ;;
    *) return 1 ;;
  esac
}
awk() { echo 'flags : xsave user_shstk ibt'; }
journalctl() {
  if [[ -n $journal ]]; then
    echo "$journal"
  else
    return 1
  fi
}

expect_guest_status() {
  local want=$1 vendor=$2 journal=$3 actual=0
  shift 3
  check_whpx_guest "$@" >/dev/null 2>&1 || actual=$?
  if [[ $actual != "$want" ]]; then
    printf 'Guest check for %s: expected %s, got %s with kernel journal %q\n' "$vendor" "$want" "$actual" "$journal" >&2
    exit 1
  fi
  printf 'PASS guest check for %s (%s, exit %s)\n' "$vendor" "${*:-explicit}" "$actual"
}

expect_guest_status 2 "Microsoft Corporation" "$legacy"
expect_guest_status 2 QEMU ""
expect_guest_status 1 QEMU "$legacy"
expect_guest_status 0 QEMU "$complete"
expect_guest_status 0 "Microsoft Corporation" "$legacy" --if-applicable
expect_guest_status 2 QEMU "" --if-applicable
expect_guest_status 1 QEMU "$legacy" --if-applicable
expect_guest_status 0 QEMU "$complete" --if-applicable
hypervisor=kvm expect_guest_status 0 QEMU "$legacy" --if-applicable
hypervisor=kvm expect_guest_status 2 QEMU "$legacy"
arch=aarch64 expect_guest_status 0 QEMU "$legacy" --if-applicable
arch=aarch64 expect_guest_status 2 QEMU "$legacy" --confirmed-whpx
expect_guest_status 1 Custom "$legacy" --confirmed-whpx
expect_guest_status 0 Custom "$complete" --confirmed-whpx
expect_guest_status 2 Custom "" --confirmed-whpx
expect_guest_status 2 QEMU "$complete" --unknown
expect_guest_status 2 QEMU "$complete" --if-applicable extra
