# Avaturm

A podcast studio in the browser. It reads webcam recordings, tracks every face for a 3D avatar and
changes the voices. Live, it shows your webcam beside an avatar that does what you do. Everything
runs on your computer: no backend, no uploads, no request to any other server.

![The studio with three speakers](docs/studio.webp)

*The people in this picture are drawn, not filmed.*

![The same speakers as avatars](docs/avatars.webp)

## What works

- **Live.** Your webcam on the left, a 3D avatar on the right that moves head and face as you do, at
  the same time. [What it has to do](docs/live-mode.md) is written down.
- **Speakers.** One to four, each with a video of their own, played in sync.
- **Face tracking.** 51 blendshape weights and the head pose for every frame, shown live and saved
  as one [track file](docs/track-format.md) per speaker.
- **Avatars.** Every speaker has a 3D avatar that does what the face in the recording does, in sync
  with the voice. It can be one of your own: [what it needs](docs/avatar-contract.md) is written down.
- **Voices.** Pitch, formants, robot, radio, room and level for every speaker, with eight presets.
  You hear the change while you move a fader.
- **Audio export.** The whole episode with the changed voices as one WAV file at 48 kHz, in sync
  with the videos. An unchanged voice does not go through the voice changer.

Not there yet: the video export and the show file. They are milestones 3 to 5 in
[START_PROMPT.md](START_PROMPT.md).

## Run it

You need Node 22.12 or newer.

```bash
npm install
npm run dev
```

Open the address it prints. Press **Go live with your webcam**, or drop recordings onto the page:
tracking starts by itself.

`npm run build` writes the app to `dist/`, plain files for any web server. `npm run preview` serves
them.

## Go live

![The webcam on the left, the avatar on the right](docs/live.webp)

*The person in this picture is drawn, too.*

With recordings open, press **Webcam** at the top. Allow the webcam when the browser asks. It is on as
long as the red sign in this view says **On air**, also while the page is hidden. **Stop the webcam**
switches it off. Nothing from it is recorded or kept, and the microphone is not used. Recordings in
the studio stay as they are. Live shows the test avatar, not one of your own.

If the avatar looks down or lifts its brows while you do not, press **Set neutral face** and look
straight ahead until the countdown on the button is over. The avatar then shows how you differ from
that face.

## Work with recordings

Start all recordings at the same time. If one was started late, set its start under **Video**.

| Key | What it does |
|---|---|
| Space | Play or pause |
| ← → | 5 seconds back or forward |
| Home, End | To the start or the end |
| 1 to 4 | Select a speaker |
| M, S | Mute or solo the selected speaker |
| A | Show the avatars or the videos |
| ↑ ↓ | Move the fader you have just used by one step |

Hold **Hold to hear the original** to compare a changed voice with its recording. Double-click a
fader for its neutral value. On the timeline, drag to move the playhead, turn the wheel to scroll
and hold Ctrl while you turn it to zoom.

To give the selected speaker another avatar, press **Load GLB** under **Face**. If a file does not
fit, the app says what is missing. Avatars move without the trembling of the tracker and bridge gaps
of up to half a second. In a longer one they go to rest until the face is back. The track file that
you save has the values as they were measured.

Chromium browsers ask where the WAV file should go and write straight to that place. Firefox writes
it to its private storage first and then hands it over as a download. That copy is deleted the next
time Avaturm is opened at the same address.

Nothing else is kept. Save the face tracks and export the audio before you close the page. The
tracks are one file per speaker: if the browser asks whether it may download several, allow it.

## Limits

- **Live needs a computer that is not busy.** On a laptop with an i9-13900HX the avatar followed every
  picture of a drawn face, 30 per second in Chromium and 23 in Firefox, 26 milliseconds after the
  browser had it. While other programs kept the graphics card busy, it took 72 milliseconds in
  Chromium. Webcam, smoothing and screen come on top. The line at the bottom shows your numbers.
  While the webcam is on, recordings are tracked more slowly, so that the avatar keeps up.
- **Live needs a page in sight.** The avatar stands still while its page is in the background.
- **Tracking takes time.** On the same laptop, busy with other work, Chromium got through about 90
  pictures per second and Firefox through 45, all speakers together. Three people who talk for an
  hour at 25 pictures per second are 270,000 pictures: 50 or 100 minutes. You can listen and work on
  the voices meanwhile, but the page has to stay open.
- **The export takes time, too.** 42 minutes with three changed voices took 5½ minutes there.
- **Four videos in 1920 × 1080** play smoothly in Chromium. Firefox showed 10 to 25 pictures per
  second of each, and fewer while faces were tracked.
- **Four avatars** got their 30 pictures per second in Chromium on the laptop above. In the Firefox of
  the automated tests it was 15. That one has no window and puts the page together [without the
  graphics card](https://github.com/mozilla-firefox/firefox/blob/main/gfx/thebes/gfxPlatform.cpp).
  A Firefox with a window has not been measured.
- **Avatars have no neutral face yet** when they follow a recording. The tracker sees raised brows in
  the drawn test faces all the time, and so their avatars raise them, too. Behind drawn glasses it
  sees less of a blink, and the eyes of the avatar do not always shut.
- **Tracking takes memory.** Chromium needed 2.3 GB for three videos in 960 × 540, 3 to 4 GB for
  four in 1920 × 1080 and 5.5 GB for one in 3840 × 2160. The length hardly matters.
- **Recordings made in a browser** have no index as WebM. Such a file is read once when you add it:
  a gigabyte took 4 to 7 seconds from a fast SSD.
- **Damaged recordings** go on behind the damage. In between it is silent, and the app says how many
  seconds are missing. Two things go unnoticed: an MP4 that Chromium has recorded may end at the
  damage, and Firefox covers up damaged AAC by itself.
- **One microphone per person.** Two voices in one recording sound rough when they are changed, and
  a strong echo gets lost.
- **Not tried with real people yet.** All tests use drawn faces and computer voices.

## Browsers

Tested with the automated tests in this repository:

| | Windows 11 | Linux (Ubuntu 24.04 in WSL) |
|---|---|---|
| Chromium | 161 | 161 |
| Firefox | 162 | 162 |

Chrome and Edge are Chromium browsers.

What a recording may contain depends on the browser. H.264, VP9, AV1, AAC, Opus and MP3 worked in
all of them, with one exception: Firefox on Linux could not read H.264 on a system without FFmpeg.
HEVC only worked in Chrome and Edge on Windows, where the graphics card has to decode it. When a
browser cannot read a file, the app says so.
Recordings that Chromium (WebM, MP4) and Firefox (WebM) had made themselves played in both.

With `privacy.resistFingerprinting` switched on, Firefox hides from the page what it takes to read
videos and webcams. Avaturm then says that it cannot open them.

Before version 164, Firefox on Linux can freeze a page that asks how late the sound comes out. This is
Mozilla's bug 2087988, and [the change that fixes it](https://github.com/mozilla-firefox/firefox/commit/2d01fc66951978aa411098070105429be18f62fd)
tells the cause. In those versions Avaturm does not ask and assumes 40 milliseconds. With Bluetooth
headphones, the lips are then ahead of the voice while you listen. What you save is not affected.

## Nothing leaves your computer

- The page carries a [content security policy](vite.config.ts) that allows its own origin only. The
  browser itself blocks everything else: in the page always, in its workers when the server sends
  the policy as a header, too.
- One test uses the whole app and fails if anything asks another origin. A second test makes such a
  request on purpose and checks that the first one would notice.
- The face tracker stays at version 0.10.35. From 1.0.0 on the package sends usage data to Google.
- Model, WebAssembly and font are part of the app. With `npm run preview` it works without a network.

**Hosting.** Any web server will do, as long as the page is opened over https or on localhost.
Workers do not inherit the policy of the page, so let the server send this header with every file.
`npm run dev` and `npm run preview` do so already.

```
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; img-src 'self'; font-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'
```

Keep footage in `input/`, tracks in `tracks/` and exports in `output/`. Git ignores all three, and
the usual video, sound and track files wherever they lie.

## How it works

Workers read every recording, so the page stays smooth: once for the faces, once for the loudness on
the timeline, and while it plays once for the sound and once for the pictures. Recordings from
browsers are read once more when they are opened, to give them an index.

| Folder | What it does |
|---|---|
| [`src/track`](src/track) | Finds the face in every frame and writes the track. Long videos are cut into stretches that several trackers work on. |
| [`src/avatar`](src/avatar) | Checks, loads and draws an avatar, and moves it by the values of a face |
| [`src/voice`](src/voice) | The voice changer: pitch and formants ([`pitch/`](src/voice/pitch)), robot, radio, room |
| [`src/audio`](src/audio) | Decodes, resamples and mixes all speakers. Playing and exporting use the same mixer, so they sound the same. |
| [`src/video`](src/video) | Shows the pictures that belong to the sound that is heard |
| [`src/file`](src/file) | Opens the pictures of recordings and finds the way through those that are damaged or have no index |
| [`src/live`](src/live) | Takes the pictures of the webcam and follows the face in them |
| [`src/studio`](src/studio) | The speakers, the playhead and what is running |
| [`src/ui`](src/ui) | The page |

The sound is the clock. Pictures follow it, and the delay of the voice changer is taken out again,
so lips and voice stay together whatever the faders say.

## Tests

```bash
npm test                                  # unit tests
npx playwright install chromium firefox   # once
npm run test:e2e                          # builds the app and uses it in both browsers
```

The browser tests make their own recordings: drawn faces and humming voices, no real people.

## Licences

All parts that are shipped allow commercial use. Their licences are in
[`public/licenses.txt`](public/licenses.txt), which is part of the app.

| Part | Version | Licence |
|---|---|---|
| `@mediapipe/tasks-vision` | 0.10.35 | Apache-2.0 |
| Face Landmarker model, `face_landmarker.task` | float16 | Apache-2.0 |
| `mediabunny` | 1.66.8 | MPL-2.0 |
| `three` | 0.188.0 | MIT |
| `@fontsource-variable/radio-canada` | 6.0.2 | OFL-1.1 |

Google has compiled more open-source code into the face tracker: OpenCV, TensorFlow Lite, Abseil,
FlatBuffers, gemmlowp, ruy, TCMalloc and libc++ (Apache-2.0), Eigen (MPL-2.0), Protocol Buffers and
XNNPACK (BSD-3-Clause), Emscripten and musl (MIT).

Only for building and testing: `vite` (MIT), `vitest` (MIT), `typescript` (Apache-2.0),
`@playwright/test` (Apache-2.0), `@types/node` and `@types/three` (MIT).

The test avatar is calculated by [a script of ours](scripts/test-avatar.ts), from no other model.
`npm run avatar` writes it again.

MPL-2.0 asks for two things: say where the source is, which `licenses.txt` does, so leave it in. And
whoever changes the files of Mediabunny itself has to publish those changes.
