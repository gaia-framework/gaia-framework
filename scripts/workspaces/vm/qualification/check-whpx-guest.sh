#!/usr/bin/env bash
# Read-only check inside an x86-64 Linux guest launched with QEMU's WHPX accelerator.
# 0 = signature absent, 1 = conflicting CPU state, 2 = outside scope or incomplete evidence.
set -euo pipefail

check_shadow_stack() {
  local flags=$1 cmdline=$2 fpu=$3

  if [[ $fpu == *"misordered xstate"* ]]; then
    echo "Linux warned about misordered xstate. Review the virtual CPU configuration before enrollment."
    return 1
  fi

  if [[ ! " $flags " =~ [[:space:]]user_shstk[[:space:]] ]]; then
    if [[ " $cmdline " =~ [[:space:]]nousershstk[[:space:]] ]]; then
      echo "Workaround present. Userspace shadow stacks are disabled in this guest."
    else
      echo "This guest does not advertise user_shstk."
    fi
    return 0
  fi

  # Check positive evidence of the state Linux actually saves. Missing early
  # boot messages alone do not establish that CET state is missing.
  if [[ $fpu =~ Enabled[[:space:]]xstate[[:space:]]features[[:space:]](0x[[:xdigit:]]{1,16})(,|[[:space:]]|$) ]]; then
    local mask=${BASH_REMATCH[1]}
    # Linux XFEATURE_CET_USER is bit 11 of the enabled xstate mask.
    if (( (mask & 0x800) != 0 )); then
      echo "Linux advertises user_shstk and includes user CET registers in the enabled xstate mask."
      return 0
    fi
  elif [[ $fpu != *"x87 FPU will use FXSAVE"* ]]; then
    echo "No usable FPU state record. Check the current boot's kernel journal." >&2
    return 2
  fi

  echo "Linux advertises user_shstk without corresponding user CET state. Review the virtual CPU before enrollment."
  return 1
}

matches_whpx_guest() {
  local mode=$1
  [[ $(uname -m) == x86_64 ]] || return 1

  # An operator can confirm WHPX on the host if firmware overrides these identifiers.
  [[ $mode == --confirmed-whpx ]] && return 0
  [[ $(cat /sys/class/dmi/id/sys_vendor 2>/dev/null) == QEMU &&
     $(systemd-detect-virt --vm) == microsoft ]]
}

check_whpx_guest() {
  local mode=${1:-}
  if (( $# > 1 )) || [[ $# == 1 && $mode != --if-applicable && $mode != --confirmed-whpx ]]; then
    echo "Usage: bash check-whpx-guest.sh [--if-applicable | --confirmed-whpx]" >&2
    return 2
  fi

  if ! matches_whpx_guest "$mode"; then
    if [[ $mode == --if-applicable ]]; then
      echo "Skipping WHPX check. No matching QEMU guest detected."
      return 0
    fi
    echo "Cannot identify the expected x86-64 QEMU guest on the Microsoft hypervisor." >&2
    return 2
  fi

  local flags cmdline fpu
  flags=$(awk '/^flags[[:space:]]*:/ { print; exit }' /proc/cpuinfo) || return 2
  cmdline=$(cat /proc/cmdline) || return 2
  if [[ -z $flags || -z $cmdline ]] ||
     ! fpu=$(journalctl --boot=0 --dmesg --no-pager --quiet --output=cat --grep='^x86/fpu:') ||
     [[ -z $fpu ]]; then
    echo "Cannot read the current boot evidence. Check kernel journal access." >&2
    return 2
  fi

  check_shadow_stack "$flags" "$cmdline" "$fpu"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  check_whpx_guest "$@"
fi
