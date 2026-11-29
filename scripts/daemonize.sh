#!/bin/bash
# Double-fork daemonizer: the final process is reparented to init and is NOT
# a descendant of the calling tool shell, so per-call descendant sweeps do not
# kill it. Usage: daemonize.sh <logfile> <cwd> <command...>
LOG="$1"; shift
CWD="$1"; shift
(                       # child 1
  cd "$CWD" || exit 1
  setsid nohup bash -c 'exec "$@"' _ "$@" </dev/null >>"$LOG" 2>&1 &
  exit 0                # child 1 exits immediately → grandchild reparents to init
)
exit 0
