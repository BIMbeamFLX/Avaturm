# Live mode

The webcam on the left, a 3D avatar on the right that does the same at the same time. Everything runs
in the page. This page decides camera, tracking, timing and the view. The avatar (file, names, mapping,
drawing) is decided by the [avatar contract](avatar-contract.md); here it is a class with five calls.

## Goal

A person clicks once, allows the webcam and sees their own picture beside an avatar that moves head and
face as they do. They can tell at any moment whether the webcam is on, and one click switches it off.

## Not part of it

Sound. Recording or saving anything from the webcam. Output to other programs. More than one face,
body, hands. Playing recordings or starting an export while live. Remembering the webcam, between
visits or across Stop, or the avatar between visits. Phones. Smoothing: tracker and avatar do it.
Holding the webcam picture back so that both tiles are in step.

## What the person sees

| State | Sign | Webcam tile | Note on it | Avatar |
|---|---|---|---|---|
| Off | | the studio or the empty page is shown | | |
| Asking | `Off air` | empty | `Waiting for the webcam` | at rest |
| Loading | `On air` | picture | `Loading the face tracker` | at rest |
| Looking | `On air` | picture | `Looking for your face` | at rest |
| Following | `On air` | picture, face lines | none | moves with the person |
| No face | `On air` | picture | `No face right now` | eases to rest (A3) |
| No picture | `On air` | last picture | `No picture right now` | eases to rest (A3) |

- **L1** `Webcam` in the studio and `Go live with your webcam` on the empty page must lead to Asking
  with one click. Playback pauses. Recordings stay open and unchanged; tracking and an export go on.
  Where the browser cannot read videos, a note replaces both ways in. *Without https, and in Firefox
  with `privacy.resistFingerprinting`, there is no `VideoFrame` either.*
- **L2** Asking must end when the browser hands over the webcam. `Stop the webcam` must work in Asking.
  The tracker loads from the click on, and Loading lasts until it is there. *Firefox's prompt never
  closes itself.*
- **L3** Looking must last until the first result. From then on a face gives Following, and none for
  0.5 s No face. *Short gaps are mostly mistakes. With something before the mouth, as a microphone is,
  the note came up to 25 times in 5 s.*
- **L4** After 1 s without a result the avatar must be driven once with `w: null` and the clock of the
  page as `t`. The state is then No picture if the webcam has been on and has sent none for 1 s, also
  while the tracker loads, else Looking. Only time in which the page is drawn counts. The next result
  ends it. *A frozen avatar looks like a working one, whatever the cause. Firefox does not report a
  webcam that stalls.*
- **L5** `Stop the webcam` and every failure must lead to Off, another webcam in the list to Asking.
  The second click of a double click on Stop must do nothing. *In the studio, the four buttons for
  the playhead are behind it, and on the empty page in a low window a link.*
- **L6** The live view must be shown in all states but Off, the studio and its sign only in Off. Studio
  keys and dropped files do nothing. With the keyboard, the focus must move to `Stop the webcam`; after
  a click with the mouse it must not. *Space is the studio's key to play, and would press Stop.* A key
  that is held must work one button only. *Else Enter on `Webcam` goes live and stops at once.*
- **L7** The tiles must have the same width and height, side by side, webcam left, at 1024 x 640 and
  1920 x 1080 CSS pixels and after a resize. The picture covers its tile, cut, never stretched.
- **L8** Until the first `load` has resolved, the avatar tile must say `Loading the avatar`, and the
  list of L43 is off.
- **L9** `Mirror` must be on at first and flip video, face lines and avatar canvas by a CSS transform.
  Texts are never mirrored. *People know their face from mirrors.*
- **L10** `Face lines` must be on at first and show or hide the outline of the face on the webcam tile.
- **L11** Once per second a line must read `<n> pictures per second, <m> ms in the page`: the results
  that the avatar has drawn in that second and their mean page delay (L28). It reads
  `0 pictures per second` without one and is empty in Asking. Time in the background is left out.

- **L43** The avatar tile must have a list of avatars and `Load GLB`, the same as under `Face`
  ([where avatars come from](avatar-contract.md#where-the-app-finds-it)). It starts with the first one
  of the folder `avatars/`, else with the test avatar. A choice replaces the avatar; until the new one
  is loaded, the old one goes on, and the webcam in any case. One that cannot be used leaves the old
  one and gives the message `<name> cannot be used. <reason>`. The choice stays after Stop. If the
  first `load` fails, the next click takes the test avatar. *A damaged file in the folder would block
  the live mode for good.*

## Camera

- **L12** Only a click on an entry button or a choice in the list may ask for the webcam.
- **L13** The request must be video only, 1280 x 720 at 30 pictures per second as `ideal`. An entry
  button names no webcam; a choice asks with `deviceId: { exact }`. *Chromium ignores a wished one.*
- **L14** The page must hold at most one webcam track, never a clone. Another webcam stops the old
  track before it is asked for. A webcam handed over after Off or another choice must be stopped at
  once and never shown; a rejection then is ignored. *Two webcams at once are untested. The price: in
  Firefox another webcam asks again, and a refusal there ends the live mode.*
- **L15** The list must be read once a webcam is on, whether it sends pictures or not, and again on
  `devicechange`. It marks the one in use, from the settings of the track. One without a name is
  `Webcam <n>`.
- **L16** A hidden page must leave the webcam on. Pictures that still come are tracked as usual. *Stop
  is the one off to learn. A tab in the background got none in Chromium, and the avatar went on at once
  when it was back. The Firefox for tests cannot hide a page.*

## Tracking

- **L17** The tracker must be that of the recordings: `@mediapipe/tasks-vision` 0.10.35, same model
  and options, mode `VIDEO`, one face, CPU unless the address says `?delegate=GPU`.
- **L18** Detection must run in a module worker, started with every click and choice, terminated with
  Off and with the next choice. The page never calls the tracker.
- **L19** A picture must be taken as `new VideoFrame(video)` inside the `requestVideoFrameCallback`
  that reports it, and transferred to the worker. Every `VideoFrame` must be closed.
- **L20** At most one picture may be with the tracker. When it is free it takes the newest; older ones
  are dropped, never queued, and none is tracked twice. *A slow computer shows fewer poses, not older.*
- **L21** The worker must draw the picture on a 2D canvas of at most 640 pixels on the long side and
  track that. *1280 cost 10 ms more in Firefox and lost a small face in 89 of 200 pictures, 640 in 2.*
- **L22** Every result must carry a `TrackFrame` as in [track-format.md](track-format.md), `w: null`
  without a face, and with a face the points of its outline for L10. None is written to a track. `t`
  must be the `now` of the callback of L19 in seconds: the clock of the page. *The tracker breaks for
  good on a time that does not rise.*
- **L23** A tracker that reports an error, loses its graphics context or does not answer a picture
  within 5 s must be ended and started again, after 1 s, then after 2 s. The third failure in a row
  ends the live mode, a time limit with the reason `It did not answer.` One result, and every start by
  L18, resets the count. *The slowest first picture took 3.3 s. Loading has no limit, nor has that of
  the avatar: a slow line needs long for 15 MB, and starting again would never end. The notes tell.*
- **L42** From Asking to Off, the trackers of all recordings must take turns: one picture at a time.
  *In Chromium, the pictures of all trackers go through one process for graphics. Beside the six of a
  long recording, the avatar got 10 pictures per second, 133 ms late; in turns 25, 67 ms late; without
  a recording 26, 60 ms late. The recording went on with 25 per second instead of 60. Firefox gave the
  avatar about 20 either way. All that while other programs used the graphics card. Tracks made in
  turns were the same.*

## Interface to the avatar

`new Avatar(canvas)`, `load(source): Promise<void>`, `drive(frame: TrackFrame): void`, `draw(now): void`,
`close(): void`. L24 to L26 bind the live mode. A1 to A5 are its needs, and the class meets them.

- **L24** One avatar per page: made and loaded with the first click, kept after Stop. After a rejected
  `load` the page calls `close()`, and the next click makes a new one. On every way into Asking and Off
  it must be driven with `{ t: 0, w: null }`. *It would return in its last pose otherwise.*
- **L25** `drive` must be called once per result, in order, and by L4 and L24, never before `load` has
  resolved. From then on `draw` must be called in animation frames, at most once per 13 ms, while the
  live view is shown. *Drawing in every frame of a 240 Hz screen added 9 ms of delay.*
- **L26** The frame is the result after L31 and L41, never mirrored. Its `t` rises, except by L24 and
  for a result that comes after L4.
- **A1** `drive` only stores. `draw` shows what was driven, in the same call if 13 ms have passed on
  the clock that it is given. Both together take at most 8 ms at the 90th percentile.
- **A2** Smoothing looks forwards only and adds at most 30 ms, at mouth and head. Known: 11 to 17 ms.
- **A3** `w: null` eases the avatar to rest; it may hold the last face for 0.25 s first. A `t` that
  falls starts it again, without easing. Frames come at any interval from 16 ms up.
- **A4** It does not mirror, draws only into its canvas, sizes it itself and fetches only its file.
- **A5** `load` rejects with one `Error` that names all that is missing. `drive` and `draw` never throw.

## Time budget

- **L27** Of the callbacks of L19, counted up to 30 per second, at least 80 % must lead to a result.
- **L28** The page delay must be at most 50 ms in the median and 75 ms at the 90th percentile. It runs
  from the moment the browser got the picture (`captureTime` of the callback, or its `now` if there is
  none) to the return of the first `draw` after the `drive` of that picture. *Not in it: sensor to
  browser, the tracker's own smoothing (calculated: 6 to 100 ms), A2, the screen.*
- **L29** L27 and L28 are measured on the reference laptop (i9-13900HX, Intel graphics, 240 Hz,
  Windows 11) in Chromium and Firefox with the production build: drawn face, 1280 x 720 at 30 per
  second, CPU, headless, nothing else on the graphics card, at least 250 results after the first 2 s.
- **L30** A person must film a real webcam at 240 pictures per second: sensor to webcam tile (a running
  clock), tile to avatar (10 blinks). **Open**, and with it a limit for the whole delay.

| Measured on 1 January 2027 | Tracked | Page delay, median / 90 % |
|---|---|---|
| Chromium 161, webcam of the browser for tests | all of 30 per second | 26 / 32 ms |
| Firefox 162, canvas stream | all of 23 per second | 26 / 30 ms |
| Chromium, while two recordings are tracked, before L42 | 93 % of 29 per second | 35 / 68 ms |
| Firefox, while two recordings are tracked, before L42 | all of 21 per second | 31 / 48 ms |
| Chromium, while other programs use the graphics card | 91 % of 25 per second | 72 / 105 ms |

From the click to the first drawn face: 0.8 s in Chromium, 1.0 s in Firefox. One `draw` took 0.4 ms in
Chromium and 1 ms in Firefox at the 90th percentile.

## From the tracker to the avatar

- **L31** With a neutral face, a weight `v` with rest `r` must become
  `min(1, max(0, v - r) * min(2, 1/(1-r)))` and the rotation `inverse(neutral.q) * q`. Without one,
  both pass unchanged. *A webcam above the screen sees a head that looks down.*
- **L41** `eyeBlinkLeft` and `eyeBlinkRight` must become `min(1, max(0, v - o) / 0.3)` instead, with
  `o = max(0.2, r)`. *The tracker never says 1 for a shut eye, and the avatar would not shut its own.
  [VMagicMirror](https://github.com/malaybaku/VMagicMirror) uses the same tracker and takes 0.2 for
  open and 0.5 for shut; its manual calls 0 to 0.3 and 0.4 to 0.7 typical. Two photos of open eyes
  gave 0 to 0.21. Avatars of recordings get the same.*
- **L32** `Set neutral face` must count `Look straight ahead: 3`, `2`, `1` on the button, one per
  second; a click starts it again. Then it takes the frames with a face from the last 0.5 s of `t`:
  the median of each weight (a blink lifts the mean) and the normalised sum of the rotations.
  With 3 or more it says `Neutral face is set`, with fewer `No face, try again`, old one kept.
  The text stands on the button until the next click. *With 2, a blink could be the median.*
- **L33** The button must be disabled in Asking, and look like it. Stop and another webcam end the
  countdown and the neutral face.

## When something goes wrong

| What happened | How the app knows | Text |
|---|---|---|
| Not allowed, by person or system | `NotAllowedError` | `The browser may not use the webcam. Allow it beside the address of the page, or for the browser in the privacy settings of your system, and try again.` |
| No webcam | `NotFoundError` | `The browser finds no webcam. Plug one in. If there is one, restart the browser.` |
| The chosen webcam is gone | `OverconstrainedError` | `This webcam is gone. Go live again to use another one.` |
| Busy, broken, slow to start | `NotReadableError`, `AbortError` | `The webcam does not start. Close other programs that use it, check the privacy settings of your system and try again.` |
| Any other rejection | any other name | `The webcam does not start.` |
| Webcam ends while live | `ended` on the track | `The webcam has stopped. It was unplugged, switched off or is no longer allowed.` |
| Tracker failed three times | L23 | `The face tracker stopped. <reason>` |
| Avatar does not load | A5 | `The avatar cannot be shown. <reason>` |

- **L34** Each row must stop the webcam, lead to Off and show exactly its text as one message, in
  Asking too. Afterwards the entry buttons must work without a reload. *On the reference laptop, the
  process for the webcam crashed in the Intel graphics driver in 52 of 262 starts of Chrome and
  Chromium and in 1 of 28 of Edge, 0.2 to 0.6 s after it was on, without this page, too. After 5 of
  10 such crashes the browser found no webcam any more. That was the webcam for tests, not a real
  one.*
- **L35** The message must not time out. It goes with a click on it, with the next one, or when a
  webcam is asked for again. *To allow a webcam, people may have to leave the page.*

## Privacy

- **L36** The sign of the live view must say `On air` exactly while the page holds a live webcam
  track, and change no later than the next animation frame.
- **L37** When the click handler of `Stop the webcam` returns, and after every failure of L34, every
  track the page was handed must be `ended`.
- **L38** Sound must never be asked for.
- **L39** No picture, frame, weight, point, neutral face or name of a webcam may be stored or leave
  the page.
- **L40** The test that fails on any request to another origin must cover the live view.

## How each requirement is checked

The browser tests run in Chromium and Firefox, that of a denied webcam only in Chromium. In most, a
drawn face replaces the webcam: it writes down every request, refuses it with each name, waits,
freezes and can be unplugged.

| Check | Requirements |
|---|---|
| `tests/unit/live-tracker.test.ts`, `live-worker.test.ts`: fake worker, video and tracker | L17 to L23 |
| `tests/unit/neutral.test.ts`, `camera.test.ts` | L13, L15, L31, L32, L41, texts of L34 |
| `tests/unit/looks.test.ts`, `tests/e2e/live.spec.ts` | L43 |
| `tests/unit/turns.test.ts`, `track-worker.test.ts`, `tests/e2e/live.spec.ts` | L42 |
| `tests/e2e/live.spec.ts`: drawn webcam, most with a fake avatar that writes down every call | L1 to L15, L22 to L26, L32 to L39 |
| The same, with the real avatar: its picture changes when the drawn jaw opens | the goal, L7, L11 |
| `tests/e2e/webcam-request.spec.ts`: the webcam that each browser has for tests | L2, L13, L37 |
| `tests/e2e/offline.spec.ts` | L40 |
| Measurement as in L29 | L27, L28, A1 |
| `tests/unit/avatar-*.test.ts`, `tests/e2e/avatar.spec.ts` | A2 to A5 |
| One person at their own webcam, on 1 January 2027 | the goal: the avatar follows a real face |
| **Open:** more people and webcams | L16 (cover the window and come back), L30; the light goes out on Stop; the texts lead to the right place in Chrome, Edge and Firefox, also when Windows forbids the webcam |

## Open decisions

1. A limit for the whole delay from the face to the screen, after L30. A start: webcam tile to avatar
   at most 75 ms, up to which a study of a virtual mirror found no harm.
2. Stop the webcam when the page is hidden (against L16).
3. Whether the neutral face, the face lines, the line of numbers and the list of webcams stay. The
   neutral weights may belong in the avatar's mapping, for recordings alike.
4. Windows narrower than 1024 pixels.
