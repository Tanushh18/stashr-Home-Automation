#!/usr/bin/env python3
"""
Keeps an Oracle Cloud Always Free VM above the idle-reclamation thresholds without getting in the way of Stashr.

Oracle treats a free VM as idle when, over 7 days, ALL of these stay below 20 %: CPU (95th percentile), network,
and (ARM / A1 shapes only) memory. Keeping ONE of them up is enough, so this does two cheap things:

  * CPU: every hour, keeps one core busy for BURN_MINUTES at the lowest priority (nice 19). The Stashr server always
    wins the CPU; the burn only uses time nobody else wants. 10 min/hour puts ~17 % of samples above 20 % on a 4-core
    VM, which lifts the 95th percentile over the line. On a 1-core AMD micro VM one core is 100 %, so it is plenty.
  * Memory (ARM only): holds MEM_PERCENT of total RAM as real, touched memory, released if the machine runs low.

Settings come from the environment (see keep-busy.service). Run: python3 keep-busy.py
"""
import os, time, threading

BURN_MINUTES = float(os.environ.get("BURN_MINUTES", "10"))      # per hour
MEM_PERCENT = float(os.environ.get("MEM_PERCENT", "25"))         # of total RAM, ARM only; 0 turns it off
MIN_FREE_MB = float(os.environ.get("MIN_FREE_MB", "1024"))       # give memory back below this much available RAM


def meminfo():
    out = {}
    with open("/proc/meminfo") as f:
        for line in f:
            k, v = line.split(":", 1)
            out[k] = int(v.split()[0]) // 1024  # MB
    return out


def is_arm():
    return os.uname().machine in ("aarch64", "arm64")


def burn(seconds):
    end = time.time() + seconds
    x = 0
    while time.time() < end:
        for _ in range(100000):
            x = (x * 1103515245 + 12345) & 0x7FFFFFFF


def cpu_loop():
    while True:
        start = time.time()
        burn(BURN_MINUTES * 60)
        time.sleep(max(60, 3600 - (time.time() - start)))


def memory_loop():
    held = None
    while True:
        m = meminfo()
        want = int(m["MemTotal"] * MEM_PERCENT / 100)
        if m.get("MemAvailable", 0) < MIN_FREE_MB:
            held = None                                  # the machine needs it: let go
        elif held is None and want > 0:
            held = bytearray(want * 1024 * 1024)
        if held is not None:
            for i in range(0, len(held), 4096):          # touch every page so it counts as used, not reserved
                held[i] = (held[i] + 1) & 0xFF
        time.sleep(300)


if __name__ == "__main__":
    os.nice(19)
    if is_arm() and MEM_PERCENT > 0:
        threading.Thread(target=memory_loop, daemon=True).start()
    cpu_loop()
