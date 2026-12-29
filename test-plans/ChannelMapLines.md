# ChannelMapLines test plan

**Source:** [`tests/ChannelMapLines.spec.ts`](../tests/ChannelMapLines.spec.ts) · **Cases:** 6

Contours (carta-frontend#2936) and vector overlays (carta-frontend#2937) in the channel map. `test_data/create-map-layers.mjs` writes images whose contour is a straight line at another place in each channel. The tests read the colored pixels of each panel and compare their places with that line. None may be more than 2 screen pixels away.

## Cases

| Case                                                                                                         | Action                                                                                                                                                          | Expected result                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Each panel has the contours of its own channel, also after paging, a step, new levels, and a zoom            | Draw a contour of a cube with 6 channels, change the page, the step, the zoom and the level, clear and draw it again while the map is on, and turn the map off. | Each panel has the line of its channel at its place. The normal view has that of the shown channel.                                          |
| Contours of a matched image with smaller pixels, a rotation and wider channels are at their place on the sky | Draw the contour of an image with half the pixel size, turned by 30 degrees, over the map of another one, before and after spectral matching.                   | Not matched, all panels have the line of its channel. Matched, each panel has that of the nearest channel, and none where it has no channel. |
| A color blending has the contours of its layers, and hides them with its button                              | Blend both images, draw their contours, and hide and show the contours of the blending.                                                                         | Both lines are at their places, and go and come back in all panels.                                                                          |
| The vectors have one scale in all panels, and their size follows the intensity of the channel                | Draw squares for the intensity of a cube whose channels have the values 1 to 6.                                                                                 | The sides are 4, 8, 12, 16, 20 and 24 pixels long.                                                                                           |
| The lines come again after a reconnect                                                                       | Lose the connection and reconnect.                                                                                                                              | All lines are back, and nothing is pending.                                                                                                  |
| An exported picture has the lines of all panels                                                              | Export the view right after the map is turned on.                                                                                                               | The picture has a line in each panel.                                                                                                        |

## Run

```sh
npm test -- --project=test-group5 tests/ChannelMapLines.spec.ts
```
