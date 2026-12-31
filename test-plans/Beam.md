# Beam test plan

**Source:** [`tests/Beam.spec.ts`](../tests/Beam.spec.ts) · **Cases:** 5

The direction of the beam in the corner of an image. The position angle of a beam is from the north to the east of the file, and not from the top of the screen. `test_data/create-beam.mjs` writes images of a source with the shape of the beam, so the beam and the source must have the same direction. The tests measure the direction from the drawn pixels.

## Cases

| Case                                                                                                                            | Action                                                                                                                                    | Expected result                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| The beam has the direction of the source in the plain, turned and flipped image, in the channel map and in an SVG too (3 cases) | Open an image with the north up, one turned by 60 degrees, or one with the east to the right. Export it as SVG, and show the channel map. | The beam is within 2 degrees of the source in all three.                                                                        |
| The beam turns with a matched image, and that of contours has the direction of the contours                                     | Match the three images, show each, and show contours of two of them on the first one.                                                     | A turned image is turned back, and its beam too. The beams of the contours have the direction of the source of the image below. |
| An image that is opened while image coordinates are shown has the beam at its size                                              | Show IMG coordinates with the button of the toolbar, then open the turned image.                                                          | The beam has 12 x 5 pixels, and the direction of the source.                                                                    |

## Run

```sh
npm test -- --project=test-group5 tests/Beam.spec.ts
```
