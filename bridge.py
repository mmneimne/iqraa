# /// script
# requires-python = ">=3.10"
# dependencies = ["pychromecast>=14"]
# ///
"""Laptop -> Nest Hub bridge.

Launches the registered Iqraa receiver on the Hub (connecting by IP, so it
works even when Cast discovery is blocked on the network) and relays
messages between it and the controller page served by server.mjs:

  controller (localhost:8080) -> server.mjs /relay/poll -> bridge -> Cast message -> Hub
  Hub -> Cast message -> bridge -> server.mjs /relay/state -> controller

Usage:
  node server.mjs                       # terminal 1
  uv run bridge.py [hub-ip]             # terminal 2 (default 192.168.68.107)
Then open http://localhost:8080/ and use the buttons or your Bluetooth ring.
"""
import json
import re
import sys
import threading
import time
import urllib.request
from pathlib import Path

import pychromecast
from pychromecast.controllers import BaseController

ROOT = Path(__file__).resolve().parent
HUB_IP = sys.argv[1] if len(sys.argv) > 1 else "192.168.68.107"
RELAY = "http://localhost:8080/relay"
NAMESPACE = "urn:x-cast:com.iqraa.quran"
APP_ID = re.search(r"CAST_APP_ID = '([^']+)'", (ROOT / "shared.js").read_text()).group(1)


def log(*args):
    print(time.strftime("%H:%M:%S"), *args, flush=True)


def relay_token():
    path = ROOT / ".relay-token"
    while not path.exists():
        log("waiting for server.mjs to create .relay-token ...")
        time.sleep(2)
    return path.read_text().strip()


def post_state(token, msg):
    req = urllib.request.Request(
        f"{RELAY}/state?token={token}",
        data=json.dumps(msg).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        urllib.request.urlopen(req, timeout=5).close()
    except OSError as err:
        log("could not report state to server.mjs:", err)


class IqraaController(BaseController):
    def __init__(self, token):
        super().__init__(NAMESPACE, APP_ID)
        self.token = token

    def receive_message(self, _message, data):
        if data.get("type") == "state":
            s = data["state"]
            log(f"Hub: {s['nameEn']} {s['surah']}:{s['ayah']}", "playing" if s["playing"] else "paused")
            threading.Thread(target=post_state, args=(self.token, data), daemon=True).start()
            return True
        return False


def connect():
    log(f"connecting to Hub at {HUB_IP} ...")
    cast = pychromecast.get_chromecast_from_host((HUB_IP, 8009, None, None, None))
    cast.wait(timeout=15)
    log(f"connected to \"{cast.cast_info.friendly_name}\"")
    return cast


def ensure_app(cast, ctrl):
    """Launch the receiver if it isn't the running app (e.g. after YouTube took over)."""
    if cast.app_id == APP_ID and ctrl.is_active:
        return True
    log(f"launching Iqraa ({APP_ID}) on the Hub ...")
    done = threading.Event()
    result = {}

    def on_launch(ok, response=None):
        result.update(ok=ok, response=response)
        done.set()

    ctrl.launch(callback_function=on_launch)
    if not done.wait(30):
        log("launch timed out")
        return False
    if not result.get("ok"):
        reason = (result.get("response") or {}).get("reason", "unknown")
        log(f"launch failed: {reason}")
        if reason == "NOT_FOUND":
            log("  the Hub doesn't know this App ID yet: wait ~15 min after registering "
                "it as a test device, then restart the Hub")
        return False
    for _ in range(50):  # wait for the namespace to be connected
        if ctrl.is_active:
            break
        time.sleep(0.2)
    ctrl.send_message({"type": "getState"})
    return True


def main():
    token = relay_token()
    cast = connect()
    ctrl = IqraaController(token)
    cast.register_handler(ctrl)
    try:
        ensure_app(cast, ctrl)
    except Exception as err:
        log(f"initial launch failed ({err}); the next command will retry")

    since = -1
    log("relaying commands from http://localhost:8080/ (Ctrl+C to stop)")
    while True:
        try:
            url = f"{RELAY}/poll?token={token}&since={since}"
            with urllib.request.urlopen(url, timeout=35) as res:
                body = json.load(res)
        except OSError as err:
            log("server.mjs not reachable, retrying:", err)
            time.sleep(2)
            continue
        since = body["seq"]
        for cmd in body["cmds"]:
            # A dropped Cast connection must not kill the bridge: pychromecast
            # reconnects on its own, so log and carry on with the next command.
            try:
                handle_command(cast, ctrl, cmd)
            except Exception as err:
                log(f"command failed ({type(err).__name__}: {err}); will retry on the next one")
                time.sleep(1)


def handle_command(cast, ctrl, cmd):
    if cmd.get("type") == "volume":  # Hub system volume, handled here
        level = cast.status.volume_level if cast.status else 0.5
        new = min(1.0, max(0.0, round(level + float(cmd.get("delta", 0)), 2)))
        cast.set_volume(new)
        log(f"volume {level:.2f} -> {new:.2f}")
        return
    if not ensure_app(cast, ctrl):
        return
    log("->", json.dumps(cmd))
    ctrl.send_message(cmd)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
