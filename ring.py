# /// script
# requires-python = ">=3.10"
# dependencies = ["evdev>=1.6"]
# ///
"""Read a Bluetooth ring directly and send its presses to the Hub.

Browsers never see most ring input on this desktop: Hyprland/Omarchy takes the
volume and track keys, and touch-style rings just move the cursor. This script
grabs the ring exclusively (so it stops changing the laptop's volume) and
posts actions to server.mjs, which forwards them to the Hub via bridge.py.

Usage:  uv run ring.py ["Ring name"]      (default "JX-05S")
Needs read access to the ring's /dev/input/event* node (see README).
"""
import json
import sys
import time
import urllib.request

import evdev
from evdev import ecodes as E

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
RING_NAME = ARGS[0] if ARGS else "JX-05S"
DEBUG = "--debug" in sys.argv  # print raw events and gesture deltas
RELAY = "http://localhost:8080/relay"

# Ring input -> what to send. Edit freely; run once and watch the output to
# see which signature each button produces.
MAP = {
    "key:NEXTSONG": {"type": "cmd", "action": "next"},
    "key:PREVIOUSSONG": {"type": "cmd", "action": "prev"},
    "key:PLAYPAUSE": {"type": "cmd", "action": "toggle"},
    "key:VOLUMEUP": {"type": "volume", "delta": 0.05},
    "key:VOLUMEDOWN": {"type": "volume", "delta": -0.05},
    "key:POWER": {"type": "cmd", "action": "toggle"},
    "swipe:up": {"type": "cmd", "action": "next"},
    "swipe:down": {"type": "cmd", "action": "prev"},
    "swipe:left": {"type": "cmd", "action": "prev"},
    "swipe:right": {"type": "cmd", "action": "next"},
    "tap": {"type": "cmd", "action": "toggle"},
    "doubletap": {"type": "cmd", "action": "mute"},
}
DOUBLE_TAP_S = 0.35


def log(*args):
    print(time.strftime("%H:%M:%S"), *args, flush=True)


def post(route, payload):
    req = urllib.request.Request(
        f"{RELAY}/{route}", data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"}, method="POST")
    try:
        urllib.request.urlopen(req, timeout=3).close()
    except OSError as err:
        log("server.mjs not reachable:", err)


def describe(msg):
    return msg.get("action") or f"volume {msg.get('delta', 0):+}"


def fire(sig):
    msg = MAP.get(sig)
    line = f"{sig} -> {describe(msg) if msg else 'not mapped'}"
    log(line)
    post("log", {"line": line})
    if msg:
        post("cmd", msg)


def find_ring():
    for path in evdev.list_devices():
        dev = evdev.InputDevice(path)
        if dev.name == RING_NAME:
            return dev
        dev.close()
    return None


def run(dev):
    """Handle one connection of the ring until it disconnects."""
    caps = dev.capabilities()
    absinfo = dict(caps.get(E.EV_ABS, []))
    span = {
        axis: (absinfo[axis].max - absinfo[axis].min) or 1
        for axis in (E.ABS_X, E.ABS_Y) if axis in absinfo
    }
    pos = {E.ABS_X: 0, E.ABS_Y: 0}
    touching = False   # finger (simulated) is down
    released = False   # BTN_TOUCH went up in the current report
    path = []          # positions at each SYN_REPORT while touching
    pending_tap = 0.0

    def gesture(start, end):
        dx = (end[E.ABS_X] - start[E.ABS_X]) / span.get(E.ABS_X, 1)
        dy = (end[E.ABS_Y] - start[E.ABS_Y]) / span.get(E.ABS_Y, 1)
        if max(abs(dx), abs(dy)) < 0.08:
            return None, dx, dy
        if abs(dy) >= abs(dx):
            return ("swipe:up" if dy < 0 else "swipe:down"), dx, dy
        return ("swipe:right" if dx > 0 else "swipe:left"), dx, dy

    dev.grab()  # exclusive: the desktop no longer sees the ring
    log(f"listening to {dev.name} ({dev.path}); press ring buttons")
    try:
        while True:
            # Resolve a single tap once the double-tap window has passed.
            if pending_tap and time.monotonic() - pending_tap > DOUBLE_TAP_S:
                pending_tap = 0.0
                fire("tap")
            event = dev.read_one()
            if event is None:
                time.sleep(0.01)
                continue
            if DEBUG and event.type != E.EV_SYN:
                log("raw", evdev.categorize(event))

            if event.type == E.EV_ABS and event.code in pos:
                pos[event.code] = event.value
            elif event.type == E.EV_KEY and event.code == E.BTN_TOUCH:
                if event.value == 1:
                    touching, path = True, []
                elif event.value == 0 and touching:
                    released = True
            elif event.type == E.EV_KEY and event.value == 1 and event.code < E.BTN_MISC:
                # Real keys (volume, track...). Pen/tool "buttons" are ignored.
                names = E.KEY.get(event.code) or str(event.code)
                name = names if isinstance(names, str) else names[0]
                fire(f"key:{name.removeprefix('KEY_')}")
            elif event.type == E.EV_SYN and event.code == E.SYN_REPORT:
                # A report is complete: positions for this frame are now known.
                if touching:
                    path.append(dict(pos))
                if released:
                    touching = released = False
                    sig, dx, dy = gesture(path[0], path[-1]) if path else (None, 0, 0)
                    if DEBUG:
                        log(f"gesture dx={dx:+.2f} dy={dy:+.2f} frames={len(path)}")
                    if sig:
                        pending_tap = 0.0
                        fire(sig)
                    elif pending_tap:
                        pending_tap = 0.0
                        fire("doubletap")
                    else:
                        pending_tap = time.monotonic()
    finally:
        try:
            dev.ungrab()
        except OSError:
            pass


def main():
    waiting = False
    while True:
        try:
            dev = find_ring()
        except PermissionError:
            dev = None
        if dev is None:
            if not waiting:
                log(f'waiting for "{RING_NAME}" (is it connected, and readable? see README)')
                waiting = True
            time.sleep(2)
            continue
        waiting = False
        try:
            run(dev)
        except PermissionError:
            log(f"no permission to read {dev.path}: add the udev rule from the README")
            time.sleep(5)
        except OSError:
            log("ring disconnected")
        finally:
            dev.close()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
