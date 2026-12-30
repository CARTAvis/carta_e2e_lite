# Crosshair test plan

**Source:** [`tests/Crosshair.spec.ts`](../tests/Crosshair.spec.ts) · **Cases:** 4

Point annotations that leave their middle open, so that they do not cover the source.

## Setup and checks

- The images are those of [Beam](./Beam.md): `beam-turned.fits` is turned on the sky, and is matched to `beam-plain.fits`.
- The lines are read from the green pixels of the canvas of the regions.

## Cases

| Test                                                                                       | Action                                                                         | Expected result                                                                                                  |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| The dialog offers them, with a size that fits, a gap and a corner                          | Choose both crosshairs in the Styling tab, change the gap, choose a corner.    | The size becomes 80 px. The corner is offered only for two lines. The annotation has the chosen values.          |
| The lines stay out of the middle and along the sides of the screen, also in a turned image | Draw a crosshair with a gap of 50%, show the turned image, then use two lines. | Lines from 20 to 40 px in the four directions, and no other green pixel. Two lines are at the chosen sides only. |
| The pointer moves them by a line, and the space between the lines is free                  | Drag a line, then a place between the lines.                                   | The first drag moves the annotation, and the second one the image.                                               |
| Region files keep them, and other programs read a cross                                    | Export and import a crosshair and a cross, as DS9 and as CRTF.                 | The styles are the same as before. The files have a cross of the format.                                         |
