# Avaturm

Browser app that turns podcast video recordings into avatar videos. Each
speaker's webcam footage drives a 3D avatar; the output is a video file with
the original audio. Everything runs client-side on Windows and Linux: no
backend, no uploads, no face data leaves the machine.

## Pipeline

1. **Track** – per-frame facial blendshape weights and head pose from each speaker's video
2. **Clean** – smooth jitter, fill dropped frames, resample to the target fps
3. **Animate** – three.js maps the weights to the avatar's morph targets and head bone
4. **Export** – frames encoded in the browser, original audio muxed in

Avatars are GLB files with ARKit-named morph targets, authored in Blender.

## Status

Empty scaffold. Nothing is implemented yet.

## Getting started

Fill in the `Environment` section of [START_PROMPT.md](START_PROMPT.md) and give
the file to your coding agent as the first message.

## Privacy

Source footage, track files and exports are excluded from git (see `.gitignore`).
Keep them in `input/`, `tracks/` and `output/`.
