# Video export

One video file of the whole episode: every speaker as an avatar, side by side, with the sound of the
audio export. It is made picture by picture, not recorded while it plays. This page decides file,
picture, timing and how it is started. The face is decided by `cleanFace` in
[`src/track/clean.ts`](../src/track/clean.ts), the figure by the [avatar contract](avatar-contract.md),
the sound by the mixer in [`src/audio`](../src/audio).

## Goal

With one to four recordings open, a person presses one button, sees how far it is, can cancel, and gets
one file that plays in ordinary players, with lips and voices in sync. A slow computer takes longer and
writes the same pictures.

## Not part of it

Choosing layout, background, size or rate of the pictures: that is the show file, milestone 4. A part of
the episode. A preview. The footage itself in the picture. Subtitles. The live mode. Two exports at the
same time.

*Milestone 3 would have allowed to record in real time. Picture by picture was not more work, so this is
the core of milestone 5, too.*

## What the person sees

| State | `Export audio` | `Export video` |
|---|---|---|
| A tracker works or waits | can be pressed | disabled |
| No tracker works or waits | can be pressed | can be pressed |
| The audio is made | `Cancel, <n> %` | disabled |
| The video is made | disabled | `Cancel, <n> %` |

Where two rows are true, the lower one counts: a recording that is added meanwhile does not take
`Cancel` away. The last two begin with `Cancel, 0 %` as soon as the place is chosen, in Firefox with the
press.

- **V1** `Export video` must be the main button at the top, `Export audio` a plain one beside it.
  Disabled, it must look like the other disabled buttons. *The button for the tracks says how far the
  trackers are. One that has failed does not hold the video up: its avatar is at rest where nothing was
  tracked.*
- **V2** One click must be enough, without any setting. Chromium asks for the place, Firefox downloads.
- **V3** A click on `Cancel` must end the export. The second click of a double click must not.
- **V4** All speakers on the table must be seen. Those that the audio export takes must be heard. If one
  with sound is not, a message says so once the place is chosen: `<names> cannot be heard right now. The
  video shows them without a voice.` *A recording is often muted because another one has its voice,
  too.*
- **V5** If there is sound but nobody is heard, nothing starts, with the text of the audio export:
  `Nobody can be heard. Unmute a speaker first.` Where no recording has sound, the video is silent.
- **V6** The click decides what is exported: faces, avatars, names, voices and starts. Later changes do
  not count. As with the audio, voice and start of the heard speakers are then saved, and here the start
  of recordings without sound, too. They are unsaved again if the export fails or is cancelled. *So the
  page now asks before the start of a recording without sound is lost.*

## The file

| Browser | File | Inside |
|---|---|---|
| Chromium and Firefox, Windows and Linux | `.webm` | VP9 and Opus |
| Chromium where it can encode both, which is on Windows | also `.mp4` | H.264 and AAC |

- **V7** What the browser can encode must be asked before the dialog opens, for the real size and rate,
  with `canEncodeVideo` and `canEncodeAudio` of Mediabunny. `.mp4` is offered as the second kind in the
  dialog, and only if H.264 and AAC both work. *AAC is missing in Firefox and in Chromium on Linux. Both
  functions ask `isConfigSupported`. In Firefox a yes for pictures is not reliable, so `canEncodeVideo`
  encodes one there.*
- **V8** The ending of the chosen name decides, in small or capital letters: `.mp4` gives an MP4,
  everything else a WebM. Where V7 finds no MP4, a name that ends in `.mp4` starts nothing. *The dialog
  of Chromium on Linux takes every name.*
- **V9** Pictures get 4 Mbit/s, variable, the sound 192 kbit/s: at most about 1.9 GB per hour. *In a
  test scene in Chromium, the PSNR against a nearly lossless video was 45 dB with VP9 and 43 dB with
  H.264. Asking for a quality instead has no effect in Firefox, though it says that it can.*
- **V10** `latencyMode` must be `quality`, in Firefox `realtime`. *Only `realtime` allows a browser to
  leave out pictures. Firefox is 2.5 times as fast with it and has left out none so far. Chromium is not
  faster.*
- **V11** Players must be able to jump: a key picture at least every 2 s, and length and index in the
  file.

## The picture

- **V12** 1920 x 1080, 30 per second.
- **V13** One tile per speaker, all of the same size, side by side in the order of the table, 24 pixels
  around and between them, on `#1d1512`. A tile is at most 1.7 times as high as wide and stands in the
  middle of the height. *Four tiles as high as the picture were empty above the heads.* It looks as on
  the stage for somebody who is heard and not selected: dark, the colour of the speaker behind the head,
  the name at the bottom left, in letters of 31 pixels. A name that is too long ends in `…`. Wall, sign,
  level and notes of the stage are not in the picture.
- **V14** Every avatar must have light, frame and smooth edges as on the stage, from the same code. It
  is loaded for the export from the file chosen under `Face`, or it is the test avatar, whatever the
  stage shows.

## Timing

- **V15** Picture `n` must have the time `n/30` s, in a WebM to the millisecond, and show the face that
  `cleanFace` gives for `n/30` minus the start of the recording. There is one for every `n/30` before
  the end of the episode, and none is left out or doubled. *That is what the studio shows at this
  moment.*
- **V16** Decoded again, the sound must be that of the audio export for the same table: same speakers,
  at most 5 ms early or late, not shorter, at most 50 ms longer. *With V15, lips and voices are in
  sync.*

## Where it runs

- **V17** One module worker must decode, mix, draw, encode and write. The page draws only what stands
  still: everything behind the avatars, and everything in front of them. *The studio stays usable, and a
  page out of sight does not draw.*
- **V18** While it runs, the page must hold a Web Lock, play a constant that nobody hears and, as long
  as it is in sight, hold a wake lock for the screen. *Edge stops a page that has been out of sight for
  15 minutes, with its workers, and Chrome with Energy Saver after five, unless it holds a lock.
  Chromium on Windows gives a page out of sight the lowest priority, unless it plays something: that
  counts from -72 dB on, and the constant has -66 dB. Windows goes to sleep after minutes without a key
  or the mouse, however busy it is. Both browsers keep it awake for a page that plays, and the wake lock
  does so where there is nothing to play on.*
- **V19** The worker must get the tracks without the outlines of the faces. *They are more than the
  rest, which is 8 MB per speaker and hour.*
- **V20** Sound and pictures must be handed over in turns, one second each, and every step awaited. *The
  file keeps in memory what one of them is ahead.*
- **V21** When the browser loses the graphics driver, the export must fail. *three.js would go on and
  write pictures without avatars, and the encoder can wait for ever.*

## Saving and cancelling

- **V22** The file must go the way of the WAV. Chromium writes beside the chosen place and puts the file
  there at the end. Firefox writes to its private storage, hands the file over as a download and deletes
  its copy the next time the app is opened. The messages are `The video is saved.` and `The video is
  saved. A copy stays in this browser until you open Avaturm again.`
- **V23** Cancel and every failure must end the worker without closing the file. The empty one that is
  left must go at once, in the private storage of Firefox with the next visit. *To close it is to put a
  piece in the chosen place. Mediabunny closes what it was given, also when the last step has failed: so
  it gets a stream of its own.* Whoever chooses a file that was there before loses it, because Chromium
  empties it at once. Its dialog asks.
- **V24** Whether the file can be put in the chosen place must be tried before the work starts. *Windows
  does not let Chromium replace a video that is still open in VLC. That would come out at the end.*
- **V25** While an export runs, closing the page must ask first.

## When something goes wrong

| What happened | Text |
|---|---|
| Nothing of V7 can be encoded | `The export failed. This browser cannot make videos. Use a current Chrome, Edge or Firefox.` |
| A name with `.mp4` where V7 finds no MP4 | `The export failed. This browser cannot make MP4 files. Choose a name that ends in .webm.` |
| Dialog closed, or cancelled | none |
| V21 | `The export failed. The browser lost its graphics driver.` |
| Avatar damaged or gone | `The export failed. The avatar of <name> cannot be used. <reason>` |
| Disk full | `The export failed. There is not enough room for the file.` |
| V24 | `The export failed. The file cannot be replaced. Close it in other programs first.` |
| All else | `The export failed. <reason of the browser>` |

- **V26** After each of them the button must work again without a reload.

## Privacy

- **V27** The test that fails on any request to another origin must cover a video export.
- **V28** Nothing but the file and the copy of V22 may be kept.

## Measured

Three speakers with changed voices, on the reference laptop (i9-13900HX, Intel graphics, on mains), no
browser window, other programs at work. Pictures per second: 30 are as fast as the episode.

| Episode | Browser | File | Time | Pictures per second | Size | Memory of the browser |
|---|---|---|---|---|---|---|
| 2:00 | Chromium 161, Windows | WebM | 46 to 61 s | 60 to 78 | 62 MB | 1.1 to 1.2 GB |
| 2:00 | Chromium 161, Windows | MP4 | 63 s | 57 | 63 MB | 1.3 to 1.4 GB |
| 2:00 | Firefox 162, Windows | WebM | 96 to 104 s | 35 to 37 | 38 MB | 1.4 GB |
| 2:00 | Chromium 161, Linux in WSL, no graphics card | WebM | 253 s | 14 | 51 MB | not measured |
| 2:00 | Firefox 162, Linux in WSL, no graphics card | WebM | 146 s | 25 | 38 MB | not measured |
| 10:00 | Chromium 161, Windows, busy | WebM | 326 s | 55 | | 1.2 to 1.5 GB |

Before the export, Chromium had 0.5 GB in the run of 10:00. The memory did not grow with the length. In
a private window of Firefox the file is built in memory, and Mediabunny ends at 4 GiB.

Chromium writes the colours as they are. Firefox converts them with the matrix of BT.601 and labels them
BT.709: the colours of the speakers come out up to 12 of 255 steps different, and pure red gets 26 of
green. Converting them ourselves would take 45 lines and make the export no faster.

## How each requirement is checked

The browser tests are in `tests/e2e/video-export.spec.ts` and run in both browsers, unless it says
otherwise.

| Check | Requirements |
|---|---|
| `tests/unit/session.test.ts`: who is seen and heard, what counts as saved, the messages, one export at a time | V4 to V6 |
| `tests/unit/still.test.ts`: the tiles for one to four speakers | V13 |
| `tests/unit/live.test.ts`: a track gives the same faces without the outlines | V19 |
| *shows everybody as an avatar, in sync…*: two drawn faces hum at different pitch, the second one late, and a third is taken off the table. Started with a double click. The file is decoded again: every picture and its time, the picture at which each mouth opens and shuts, avatar, colour, lamp and name of each, the sound, the length in the head of the file and its size. Once more with the second one muted | V1 to V4, V6, V9, V11 to V16, V18, V22 |
| *goes to the place that was chosen…*, Chromium: the kinds in the dialog, WebM and MP4 by the ending, the sound of the MP4, a place that is taken, an encoder that fails at the very end | V2, V7, V8, V16, V22 to V24 |
| *can be cancelled…*: also after a recording was added and everybody was taken off the table. The locks, also after a while out of sight, the constant, and the question before the page is closed | V3, V18, V23, V25 |
| *makes no MP4…*, Chromium, and *says so when the browser cannot make videos* | V7, V8 |
| *says what went wrong, and works again*: avatar gone, graphics driver lost, disk full, then a whole video. Its copy is gone with the next visit | V21, V22, V26, V28 |
| `tests/e2e/avatar.spec.ts`: light, frame and edges, in the page | V14 |
| `tests/e2e/offline.spec.ts` | V27 |
| Read in the code, no test: `latencyMode`, smooth edges in the video, what the worker does | V10, V14, V17 |
| The measurement above | V9, V20 |
| The example in VLC, and with the decoders of Windows: both kinds | the goal |
| **Open:** a person watches an export of a real episode | the goal |

## Open decisions

1. A press while faces are still tracked could wait for them instead of being disabled.
2. Who is not heard could be left out of the picture.
3. The names in the picture, and the look behind the avatars. Both belong to the show file.
4. The colours of Firefox.
