# Avatar contract

What a 3D figure needs so that the app can move it. The app checks every file and names everything
that is missing at once.

[`public/models/test-avatar.glb`](../public/models/test-avatar.glb) fulfils the contract. Import it
into Blender to see how it is made. [A script](../scripts/test-avatar.ts) calculates it.

## In short

| | |
|---|---|
| File | One `.glb` file (glTF 2.0) with everything inside. No Draco, Meshopt or KTX2 compression. |
| Size | Metres. The head is about 23 cm high from the chin to the top. |
| Direction | Upright, +y up, face to +z. The figure's left is at +x. In Blender: z up, face to −Y. |
| Head | One bone named `Head`. |
| Face | 51 shape keys (morph targets) with the [names below](#the-51-shapes). |
| Colour | If you like: a material named `Speaker`. |

Names count exactly, with capital and small letters. Where the figure stands in the file does not
matter, the app looks for the bone.

## Where the app finds it

- **Load GLB** opens a file, under **Face** for a speaker or on the avatar when you are live. It is in
  both lists until the page is closed.
- Files in the folder `avatars/`, which you make beside `src/`, belong to the app: `avatars/Robot.glb`
  is always in the lists, as `Robot`. Live starts with the first one.
- Git leaves that folder out, so nobody gets your figures with the code. `npm run build` puts them into
  the app: whoever can open it can copy them.

## The bone `Head`

- It starts where the head turns on the neck: in the middle between left and right, at the height of
  the ear lobes, a little behind them. Its direction and roll do not matter.
- Everything on the head follows this bone alone: face, eyes, teeth, hair, glasses. In the neck, the
  weight passes over to the bone below.
- The app moves no other bone. They stay as they are in the file, the eyes too.
- At rest the figure looks straight ahead, with open eyes, closed mouth and a relaxed face. The app
  turns it from there, so the sides of the head and the underside of the chin come into view.

## The 51 shapes

- A shape is at rest at 0 and goes as far as it can at 1. The app shows every value in between and
  adds up several shapes at the same time.
- **Left and right belong to the figure.** `eyeBlinkLeft` closes the eye at +x. When you look at the
  face in Blender, that is the one on the right.
- All 51 have to be in the file. For something the figure cannot do, add a shape key that moves
  nothing.
- A name may be on several objects, and the app moves all of them: `jawOpen` is on the face, the lower
  teeth and the tongue, the eyeballs have the eight `eyeLook…`. An object needs only its own shapes.
- Shapes with other names do no harm and stay at rest. `tongueOut` is not tracked.

| Shape | At 1 |
|---|---|
| `eyeBlinkLeft`, `eyeBlinkRight` | The lids of this eye are closed. |
| `eyeSquintLeft`, `eyeSquintRight` | The eye is narrow. Mostly the lower lid moves. |
| `eyeWideLeft`, `eyeWideRight` | The upper lid is high, white shows above the iris. |
| `eyeLookUpLeft`, `eyeLookUpRight` | The eyeball is turned up by about 30°, the upper lid goes with it a little. |
| `eyeLookDownLeft`, `eyeLookDownRight` | The eyeball is turned down by about 30°, the upper lid goes with it a little. |
| `eyeLookInLeft`, `eyeLookInRight` | The eyeball is turned towards the nose by about 30°. |
| `eyeLookOutLeft`, `eyeLookOutRight` | The eyeball is turned away from the nose by about 30°. |
| `browDownLeft`, `browDownRight` | The brow is low and close to the nose. |
| `browInnerUp` | The inner ends of both brows are high. |
| `browOuterUpLeft`, `browOuterUpRight` | The outer end of the brow is high. |
| `cheekPuff` | Both cheeks are full of air. |
| `cheekSquintLeft`, `cheekSquintRight` | The cheek is pushed up towards the eye. |
| `noseSneerLeft`, `noseSneerRight` | The side of the nose is pulled up, the lip below it a little. |
| `jawOpen` | The jaw has swung open as far as it can, with chin, lower lip, lower teeth and tongue. |
| `jawForward` | The jaw is pushed forwards. |
| `jawLeft`, `jawRight` | The jaw is pushed to this side. |
| `mouthClose` | The lips meet although the jaw is open. Make it with `jawOpen` at 1: with both at 1, the chin is down and the mouth shut. Alone it looks wrong, and it never comes alone. |
| `mouthSmileLeft`, `mouthSmileRight` | The corner of the mouth is pulled up and outwards. |
| `mouthFrownLeft`, `mouthFrownRight` | The corner is pulled down. |
| `mouthDimpleLeft`, `mouthDimpleRight` | The corner is pulled back into the cheek. |
| `mouthStretchLeft`, `mouthStretchRight` | The corner is pulled outwards and a little down. |
| `mouthPressLeft`, `mouthPressRight` | The lips are pressed together on this side. |
| `mouthUpperUpLeft`, `mouthUpperUpRight` | The upper lip is raised on this side and shows the teeth. |
| `mouthLowerDownLeft`, `mouthLowerDownRight` | The lower lip is pulled down on this side. |
| `mouthLeft`, `mouthRight` | Both lips are moved to this side. |
| `mouthFunnel` | The lips are open and round, as in “oh”. |
| `mouthPucker` | The lips are closed and pushed forwards, as for a kiss. |
| `mouthRollUpper`, `mouthRollLower` | The lip is rolled inwards over the teeth. |
| `mouthShrugUpper`, `mouthShrugLower` | The lip is pushed up and outwards, as by a raised chin. |

## What you see

- The app brings its own camera and light. The background is transparent.
- The picture shows 42 cm in height, from 16 cm below the start of the bone `Head` to 25 cm above it,
  and at least 28 cm in width. In a wide one, both shoulders are visible. A narrow one shows more above
  the head, and up to 20 cm below the bone. So the body has to go on for at least that far.
- A material named `Speaker` gets the colour that the speaker has in the app. Use it for a shirt or
  headphones. A texture on it is multiplied with the colour, so keep it bright.
- Materials are Principled BSDF with colour, metallic, roughness, normal map and alpha. Textures are
  PNG, JPEG or WebP.
- Up to four avatars are drawn at the same time. What costs time are the vertices of objects with
  shapes: stay below about 10,000 for all of them together. Keep hair and clothes free of shapes.
- Cameras, lights and animations in the file are ignored.

## In Blender

These steps are tested with Blender 5.1.

1. Model the figure in metres, upright, with the face to −Y, so that the front view (Numpad 1) shows
   the face. Apply subdivision and other modifiers **before** you add shape keys. Blender cannot apply
   them afterwards, and they would be missing in the file.
2. Add an armature with two bones: one for the body, its name is free, and its child `Head`.
3. Parent every object to the armature: *Ctrl P → Armature Deform → With Empty Groups*. That adds the
   armature modifier and a vertex group for each bone. Assign the head to the group `Head` with
   weight 1.
4. Select the face and run this in the *Scripting* tab. It adds a shape key for every name that is
   still missing. Then model them one by one in Edit Mode.

   ```python
   import bpy

   NAMES = """
   browDownLeft browDownRight browInnerUp browOuterUpLeft browOuterUpRight cheekPuff
   cheekSquintLeft cheekSquintRight eyeBlinkLeft eyeBlinkRight eyeLookDownLeft eyeLookDownRight
   eyeLookInLeft eyeLookInRight eyeLookOutLeft eyeLookOutRight eyeLookUpLeft eyeLookUpRight
   eyeSquintLeft eyeSquintRight eyeWideLeft eyeWideRight jawForward jawLeft jawOpen jawRight
   mouthClose mouthDimpleLeft mouthDimpleRight mouthFrownLeft mouthFrownRight mouthFunnel
   mouthLeft mouthLowerDownLeft mouthLowerDownRight mouthPressLeft mouthPressRight mouthPucker
   mouthRight mouthRollLower mouthRollUpper mouthShrugLower mouthShrugUpper mouthSmileLeft
   mouthSmileRight mouthStretchLeft mouthStretchRight mouthUpperUpLeft mouthUpperUpRight
   noseSneerLeft noseSneerRight
   """.split()

   face = bpy.context.object
   if not face.data.shape_keys:
       face.shape_key_add(name="Basis")
   for name in NAMES:
       if name not in face.data.shape_keys.key_blocks:
           face.shape_key_add(name=name, from_mix=False).value = 0
   ```

5. Give eyeballs, lower teeth and tongue the shape keys that move them, with the same names.
6. Export with *File → Export → glTF 2.0*. The settings of a new file fit:
   - *Format*: glTF Binary (.glb)
   - *Transform → +Y Up*: on
   - *Data → Mesh → Apply Modifiers*: **off**
   - *Data → Shape Keys* and *Shape Key Normals*: on
   - *Data → Compression*: off

## What the app says

A file that does not fit changes nothing: the avatar that was there stays. The message stands below
the button.

| Message | What to do |
|---|---|
| The bone Head is missing. | Rename the bone, not the object or the armature. With several scenes, open the one with the figure before you export. |
| The shape … is missing. | Add it, if need be without any movement. Muted shape keys are not exported. |
| It has no shape with a name of the contract. | Turn *Apply Modifiers* off. It drops the shape keys of every object that has more modifiers than the armature. |
| … (the file has …) | There is a similar name. Rename it. |
| No mesh with shapes follows the bone Head. | The face needs the armature modifier, and its vertices weight in the group `Head`. |
| It is compressed with … | Turn *Compression* off. |
| Parts of it are in other files. | Choose the format glTF Binary (.glb). |
| It is not a GLB file. The end of the file is missing. The file is damaged. | Export or copy it again. |

The app does not notice these:

| What you see | What to do |
|---|---|
| The back of the head | The face has to look to −Y in Blender. |
| A tiny or a huge head | The head has to be about 0.23 m high. Look at *Dimensions* in the sidebar (N). |
| The head turns, but the eyes or the hair stay | Give them the vertex group `Head`, too. |
| The wrong eye blinks | Left is at +X in Blender. |
