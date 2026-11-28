# Iqraa — Quran carousel for Google Nest Hub (1st gen)

Shows the Quran one ayah per slide on a Nest Hub, plays the recitation, and
auto-advances in step with the reciter. You control it from an Android phone,
and a Bluetooth ring paired with that phone works as a remote.

```
[BT ring] --bluetooth--> [Android Chrome: controller]  --Cast custom messages-->  [Nest Hub: receiver]
                          index.html / controller.js     urn:x-cast:com.iqraa.quran   receiver/
```

The Nest Hub can't pair Bluetooth input devices (its Bluetooth is audio-only),
so the ring pairs with the phone and the controller page relays its input.

## On the Hub

- Tap: play/pause. Swipe right/up: next ayah. Swipe left/down: previous.
- The speed pill (top right, e.g. "1×") cycles 0.5× → 2×; the controller has a Speed menu, `+`/`-` step it.
- The word being recited is highlighted (gold) for reciters marked ✦, using quran.com's
  word timings (`data/timings/`, regenerate with `npm run timings`). Those reciters play
  quran.com's audio files so the timings line up. Toggle it on the controller.
- Tap the surah name (top left) to open a touch grid of all 114 surahs.
- **Mute** keeps the recitation running silently, so the carousel keeps
  advancing at the reciter's pace.
- The speaker and sun/moon buttons (top right) toggle **mute** and the **dark/light theme**; the controller has the same buttons and follows the Hub.

## Layout

| Path | What |
|---|---|
| `receiver/` | Cast Web Receiver that runs on the Hub (carousel, audio, touch) |
| `index.html`, `controller.*` | Phone controller: Cast button, transport, go-to, reciter, ring input + Learn mode |
| `shared.js` | **`CAST_APP_ID`**, message namespace, reciter list |
| `data/` | Uthmani text (114 surahs, 6236 ayahs) from api.quran.com — regenerate with `npm run data` |

Audio streams per ayah from everyayah.com. The font is Amiri Quran (Google Fonts).

## Run locally (no Hub needed)

```sh
npm run dev            # python3 -m http.server 8080
```

- Controller: http://localhost:8080/
- Receiver preview at Hub size: http://localhost:8080/receiver/?dev=1
  (optional `&s=2&a=255` to start at an ayah, `&autoplay=1` to start reciting)

When there's no Cast session, the controller drives the preview tab through a
`BroadcastChannel`. Open both in the same browser, side by side. You can pair
the ring with this laptop to test it here. The preview also takes the keyboard
(arrows, Space, `n`/`p` for surahs) and swipes/taps.

## Put it on the Hub

1. **Host it over HTTPS.** Any static host works, e.g. GitHub Pages, so the
   receiver lives at `https://<you>.github.io/iqraa/receiver/`.
2. **Register the receiver** at https://cast.google.com/publish (one-time $5 fee):
   *Add new application → Custom Receiver*, receiver URL = the `receiver/` URL
   above. Copy the **App ID**.
3. **Register the Hub as a test device** in the same console (*Add new device*,
   using the Hub's serial number from the Google Home app → device settings →
   Device information, or the label on the base). Wait ~15 minutes, then
   reboot the Hub. You never need to *publish* the app; unpublished apps run on
   registered test devices.
4. Set `CAST_APP_ID` in `shared.js` and redeploy.
5. On the Android phone (same Wi‑Fi as the Hub) open
   `https://<you>.github.io/iqraa/` in Chrome, then tap the Cast icon and pick the Hub.

The Hub keeps reciting if the phone sleeps. Reopening the page reconnects
automatically.

## Control the Hub from this laptop (ring paired with the laptop)

Cast discovery doesn't work from the laptop on this network, so the bridge
connects to the Hub by IP:

```sh
node server.mjs            # serves the controller + relay on :8080
uv run bridge.py           # launches Iqraa on the Hub (192.168.68.107) and relays
```

Open http://localhost:8080/. The status reads "Hub connected via laptop relay",
and the buttons now control the Hub.

### Ring paired with the laptop: `ring.py`

On Hyprland/Omarchy the desktop takes the ring's volume and track keys before
the browser sees them, and touch-style rings (like the JX-05S) just move the
cursor. `ring.py` reads the ring directly, grabs it exclusively (so it stops
changing the laptop's volume), and sends its presses to the Hub:

```sh
uv run ring.py             # default ring name "JX-05S"; pass another name as an argument
```

It needs read access to the ring's input device. Allow it once with a udev rule
(then turn the ring off and on):

```sh
echo 'SUBSYSTEM=="input", KERNEL=="event*", ATTRS{name}=="JX-05S", TAG+="uaccess"' \
  | sudo tee /etc/udev/rules.d/70-iqraa-ring.rules
sudo udevadm control --reload && sudo udevadm trigger --subsystem-match=input --action=change
```

Default mapping (edit `MAP` in `ring.py`): next/previous track and swipe
up/right → next ayah; swipe down/left → previous; tap → play/pause;
double tap → mute; volume up/down → Hub volume. Each press also appears in
the controller page's log.

## Bluetooth ring (phone / browser)

Pair the ring with the phone in Android's Bluetooth settings, open the
controller and tap **Ring mode**. That makes the whole screen a touch pad and
keeps the screen awake. Ring input only reaches the controller while the page
is in the foreground.

Press a ring button and look at the **log** in the *Bluetooth ring* card to see
what it sends:

| Ring type | Shows up as | Notes |
|---|---|---|
| Swipe / TikTok scroll ring | `swipe:up`, `swipe:down`, `tap`, `doubletap` | Use Ring mode so the fake touches land on the pad |
| Keyboard / page turner | `key:ArrowRight`, `key:PageDown`, … | Works anywhere on the page |
| Mouse-wheel mode | `wheel:down`, `wheel:up` | Use Ring mode |
| Media buttons | `media:nexttrack`, `media:play`, … | Turn on **Capture media buttons** first (plays silent audio to own the phone's media session) |
| Volume-only | — | Android doesn't give volume keys to web pages; re-map the ring if it has a mode switch |

Defaults: next = swipe up/right, →, ↓, PageDown, next-track; previous = the
opposite; play/pause = tap, Space, Enter, play/pause. Tap **Learn** next to an
action, then press a ring button to assign it. Mappings are saved on the phone.

## Message protocol (`urn:x-cast:com.iqraa.quran`, JSON)

Controller → receiver:
- `{type:'cmd', action}`: `next | prev | toggle | play | pause | nextSurah | prevSurah | mute | theme | picker | faster | slower`
- `{type:'goto', surah, ayah}`: ayah `0` = bismillah slide
- `{type:'settings', reciter?, repeat?, muted?, theme?, rate?}`: repeat `off | ayah | surah`, theme `dark | light`, rate `0.5 … 2`
- `{type:'getState'}`

Receiver → controller: `{type:'state', state:{surah, ayah, verses, playing, muted, theme, rate, reciter, repeat, nameAr, nameEn}}`
