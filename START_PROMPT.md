You are building **Avaturm**: a browser app that turns podcast video
recordings into avatar videos. Each speaker's webcam footage drives a 3D
avatar; the output is a video file with the original audio. Everything runs
client-side: no backend, no uploads, no face data ever leaves the machine.

## Pipeline (all in the browser)
1. Track – load one video file per speaker, run face tracking per frame and
   get blendshape weights (ARKit-style) plus head pose. Suggested default:
   MediaPipe Face Landmarker for web (@mediapipe/tasks-vision), run in a Web
   Worker so detection does not block the UI.
2. Clean – smooth jitter (One Euro filter or similar), fill dropped frames,
   resample to the target fps.
3. Animate – three.js scene. The avatar is a GLB with ARKit-named morph
   targets and a head bone (authored in Blender, exported as glTF). Map
   weights to morph targets by name and head pose to the head bone.
4. Export – encode the rendered frames in the browser and mux in the original
   audio.

## Requirements
- Static web app (Vite + TypeScript), no server component.
- Must work on Windows and Linux in current Chrome/Chromium/Edge and Firefox
  desktop.
- Fully offline at runtime: bundle the tracking WASM files and the model file
  with the app. No CDN, no telemetry, no requests to other origins. Add a
  check that fails if the app requests anything from another origin.
- Feature-detect codecs (isConfigSupported) instead of assuming them. AAC
  encoding is missing on desktop Linux, so the default export must use codecs
  available on both systems (e.g. Opus audio); offer H.264/AAC MP4 only where
  the browser supports it.
- Open-source dependencies only, with licences that allow commercial use in
  the EU; list each licence in the README.
- Show config (show.json, import/export as a file): speakers -> avatar file,
  camera/layout, background, resolution, fps. Same config = same look in
  every episode.
- Multi-speaker: N input videos -> N avatars in one scene, in sync by
  timestamps.
- Avatar contract: document the required morph-target names and head-bone
  name so any avatar that meets it works. Include a simple test avatar that
  fulfils it.
- Tests for the track data format and the morph-target mapping.
- Source footage, track files and exports stay out of git (input/, tracks/,
  output/ are already ignored).

## Environment
- OS: Windows (x64) and Linux
- Browsers: [fill in]
- GPU: [fill in]
- Speakers per episode: [fill in]

## How to work
1. Check the current docs for the tracking library, three.js and
   WebCodecs/muxing before writing code; do not rely on remembered APIs.
2. Reply first with: repo structure, track data format, avatar contract,
   export approach (codec and container per browser and OS) and open
   questions. Wait for my OK.
3. Then build in milestones, each runnable on its own:
   M1: load a video -> tracking overlay + live blendshape values
   M2: test avatar driven by the track in three.js
   M3: end-to-end export with audio (real-time capture is fine here)
   M4: show config + multi-speaker scene and layout
   M5: frame-accurate offline export (WebCodecs + muxer), independent of
       machine speed
