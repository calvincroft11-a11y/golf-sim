# Golf Sim

A two-camera golf launch monitor and simulator. A laptop and an iPhone watch
the ball from two angles; the laptop shows each shot's numbers and flies it
down a 3D range. Everything runs in the browser and on Cloudflare Workers.

- **Face-on camera** (the phone by default): ball speed, launch angle, club
  speed, attack angle (when the club is seen twice before impact), tempo.
- **Down-the-line camera** (the laptop by default): start direction and club
  path.
- From those: face angle (D-plane), spin and spin axis, and a ball-flight
  simulation for carry, total, apex, curve, descent and shot shape.

Every number in the app is tagged as *measured*, *estimated*, *assumed* or
*simulated*, so you can tell what the cameras saw from what the physics
filled in. The Setup tab spells out which is which.

## Running it

Needs Node 24 (the API tests use `node:sqlite`).

```bash
npm install
npm run dev:https   # laptop: https://localhost:5173
```

Open the laptop page, then scan its QR code with the iPhone on the same
Wi-Fi. iOS only allows the camera over HTTPS, which is why the dev server
uses a self-signed certificate: accept the warning on the phone.

To deploy (creates the D1 database on first run):

```bash
npm run deploy
```

### Mac app

The laptop side can also run as a Mac app that opens the deployed site in
its own window, keeps the display awake and doesn't throttle the camera
when the window is covered.

```bash
npm run app:build   # dist-app/mac-arm64/Golf Sim.app
```

On first launch it asks for the address `npm run deploy` printed. Use
`npm run app:dev` to point it at the local dev server instead.

## Setting up the cameras

1. **Face-on**: 8–10 ft from the ball, square to the target line, knee
   height, with ~3 ft behind the ball and 7+ ft in front of it in the picture.
2. **Down-the-line**: 7–10 ft directly behind the ball on the target line,
   hip height, looking at the target.
3. Press **Calibrate** on each: tap the ball, then a point toward the target.
4. When the ring around the ball turns green, hit away.

Bright, even light gives a faster shutter and less blur. A white ball on a
darker mat works best. Set altitude, temperature and how firm the ground is
in the Setup tab.

## How it fits together

| Where | What |
| --- | --- |
| `src/hub/` | The laptop dashboard: pairing, shot assembly (`assembler.ts`), history and saving (`shots.ts`) |
| `src/phone/` | The phone camera page |
| `src/camera.ts`, `src/vision/` | Capture, calibration and per-frame shot detection; each device analyses its own frames |
| `src/physics/` | Combining the two cameras, impact model, ball flight, air and ground |
| `src/net.ts`, `src/reliable.ts`, `src/protocol.ts` | The link to the pairing room: reconnects, clock sync, resent measurements, and checks on every message |
| `src/rtc.ts` | Live phone preview on the laptop over WebRTC (display only; not used for measuring) |
| `worker/` | The Cloudflare Worker: the pairing room (a Durable Object per code) and the shot API on D1 |
| `desktop/` | The Mac app (Electron) |

The phone and laptop pair with a 6-character code. The pairing room relays
messages between them; it never sees video. Shot history is stored per code
and guarded by a token only the laptop keeps.

## Checks

```bash
npm run typecheck
npm test
```

Vision tests render synthetic swing videos and check the detector recovers
the speeds and angles they were built with. CI runs both on every push.
