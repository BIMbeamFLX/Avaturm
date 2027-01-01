# Track format

A track holds the face of one speaker for every frame of one video. It is a JSON file named
`<video>.track.json`. It holds all that moves an avatar. The app cannot open it, so keep the video.

```json
{
  "format": "avaturm-track",
  "version": 1,
  "source": { "name": "anna.mp4", "durationS": 1830.4, "width": 1920, "height": 1080 },
  "tracker": {
    "name": "mediapipe-face-landmarker",
    "version": "0.10.35",
    "modelSha256": "64184e22…",
    "delegate": "CPU"
  },
  "blendshapes": ["browDownLeft", "browDownRight", "…"],
  "frames": [
    { "t": 0, "w": [0.0132, 0.0127], "q": [0.0123, -0.0871, 0.0044, 0.996], "p": [1.21, 0.4, -41.5] },
    { "t": 0.033333, "w": null }
  ]
}
```

| Field | Meaning |
|---|---|
| `format`, `version` | Always `avaturm-track` and `1`. A reader refuses anything else. |
| `source` | The video the track was made from. Sizes are display pixels, after rotation. |
| `tracker` | What produced the numbers. On the CPU, the same browser on the same computer gives the same numbers every time. Others differ slightly. |
| `blendshapes` | Names of the weights, in the order of `w`. |
| `frames` | One entry per video frame from time 0 on, times strictly rising. |
| `frames[].t` | Presentation time in the video, in seconds. Not a frame number: webcams drop frames. |
| `frames[].w` | Weights 0..1, or `null` when no face was found. Then `q` and `p` are missing. |
| `frames[].q` | Head rotation, unit quaternion `x, y, z, w`. Neutral is `0, 0, 0, 1`: face to the camera. |
| `frames[].p` | Head position. The camera is at the origin and looks along −z. |

## Conventions

- Right-handed axes: +x to the right of the picture, +y up, +z towards the camera. three.js and
  glTF use the same axes.
- **Left and right belong to the speaker**, not to the picture. `eyeBlinkLeft` closes the speaker's
  left eye, which is on the right of an unmirrored picture.
- Positive yaw turns the head to the speaker's left, positive pitch looks down, positive roll tilts
  towards the speaker's right shoulder.
- The unit of `p` is the centimetre of the tracker's average head model. Real heads and lenses
  differ, so use it for movement, not for measuring.
- Weights are the raw output of the tracker. Smoothing and filling gaps is the job of the reader.
  The app does it in [`src/track/clean.ts`](../src/track/clean.ts).
- `eyeBlinkLeft` and `eyeBlinkRight` do not come near 1. Shut eyes reach 0.27 to 0.77 in our test
  videos. For our avatars, 0.2 is open and 0.5 is shut.
- Some frames may be missing: those before time 0, which an edit list has cut off, and those that
  cannot be decoded, up to the next key frame. So go by the times, never by the number of entries.
- Long videos are tracked in stretches of 60 s, several at a time. Every tracker starts one second
  before its stretch, so there is no jump where two stretches meet.

## Names

The 51 names are Apple's ARKit names without `tongueOut`, which the tracker does not measure.
They are listed in [`src/track/blendshapes.ts`](../src/track/blendshapes.ts). Match weights by
name, never by position.

## Reading a track

`parseTrack(json)` in [`src/track/format.ts`](../src/track/format.ts) checks the whole file and
throws a `TrackFormatError` that names the first wrong field, for example
`frames[12].w[3]: expected 0..1, got 1.2`.
