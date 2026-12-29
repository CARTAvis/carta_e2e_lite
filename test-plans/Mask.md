# Mask test plan

**Source:** [`tests/Mask.spec.ts`](../tests/Mask.spec.ts) · **Cases:** 8

The tests read the drawn pixels back from the GPU, and count those with a value. The pixels of `cube.fits` are known, so 1.5 is exactly the value of one row.

| Test                                                                                     | Action                                                                                                                  | Expected result                                                                                                                                               |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A mask hides pixels in the image and in the histogram                                    | Mask the pixels below 1.5 in the Mask tab, go to the next channel and back, mask the range inside, and remove the mask. | The pixels of exactly 1.5 stay. The histogram has only the pixels that stay. The Image List shows `M` with what is hidden. The next channel has the mask too. |
| A drag in the histogram gives the range, and its edge means no limit                     | Press the select button, and drag from the middle of the histogram to its right edge.                                   | From has the value, and To is empty. The image changes only after Apply, and the clip range does not change.                                                  |
| A workspace keeps the mask, and makes a moment image with the mask that it was made with | Make a moment image without a mask and one with 1.5, set the mask to 1.75, save the workspace and open it.              | All three images have as many pixels as before.                                                                                                               |
| A mask is there again after a lost connection                                            | Set a mask, cut the connection, reconnect and go to another channel.                                                    | The other channel is masked.                                                                                                                                  |
| A mask counts in every panel of an open channel map                                      | Open the channel map, then set a mask.                                                                                  | Each panel has only the pixels of its channel that stay.                                                                                                      |
| A mask that is applied during playback stops it, and counts for the shown channel        | Start the playback, press Apply, then remove the mask.                                                                  | The playback stops. The shown channel is masked, and has all pixels again at the end.                                                                         |
| The dialog saves an image with its mask, without its mask                                | Save a masked image, with and without the switch "Save without the mask".                                               | The masked pixels are NaN in the file, or have their values.                                                                                                  |

## Run

```sh
npm test -- --project=test-group1 tests/Mask.spec.ts
```
