# Sourced: the functions of the experiments' target.sh, which finds the root from
# $0. That script is in another folder, so give it this root.
eval "$(sed "s#^root=.*#root='$root'#" "$root/packages/bundler/native/hermes/experiments/target.sh")"
target_system() { # sets $system for system-$system.cpp
  case "$1" in android) system=android arc= ;; *) system=apple arc=-fobjc-arc ;; esac
}
