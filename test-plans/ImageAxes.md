# ImageAxes test plan

**Source:** [`tests/ImageAxes.spec.ts`](../tests/ImageAxes.spec.ts) · **Cases:** 9

Images with more axes than the sky, the frequency and Stokes, and images that show other axes than the first two. `test_data/create-axes.mjs` writes small cubes whose values tell their place on each axis. The tests read values of pixels that the backend sends, and the range of the shown plane, so they do not trust the numbers that the app shows. They need a backend that knows the axes (carta-protobuf `dev-rust`).

## Cases

| Case                                                                                                                       | Action                                                                                     | Expected result                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| The times of a cube have a slider, are played in their order, and come from the cache when they are shown again            | Go to several times and back, change the channel, and play.                                | The values are those of each time, no tiles come for a time that was shown before, the channel stays, and no time is left out in the playback. |
| A time series has the times of a cube, with another image between two of them                                              | Make a series of a cube and an image at 01:30.                                             | The image is between 01:00 and 02:00, and each step shows its image and time.                                                                  |
| With a slow server, a cube of a series becomes active only together with its new time, also in another panel               | Show both images side by side, hold the request for the new time, and go to the next time. | The other image stays active until the cube has the new time. The cube is never active with its old time.                                      |
| The dialog opens the waterfall of a cube, whose sky axes have sliders                                                      | Open the dialog in the file browser, choose the waterfall and DEC 2, and move along RA.    | Only a file with unusual axes has the button. The sentence, the name, the values and the coordinates are those of the waterfall.               |
| A turned cube opens as in the file, and its notice opens the sky beside it                                                 | Open a cube with FREQ, RA and DEC, and click the button of the notice.                     | The first image shows FREQ by RA. The second one shows the sky, and has the axes in its name. A usual cube has no notice.                      |
| An axis of energies has a slider, and is played until another image becomes active                                         | Go to an energy and a time, play the energies, and show another image.                     | The values are right, the playback goes round and stops at the other image, and the mode comes back with the first one.                        |
| With time as channels, the channel map has a time in each panel, and the profile is a light curve                          | Open a cube with TIME as its channels.                                                     | The Animator, the spectral profiler and the panels show the date and time.                                                                     |
| After a reconnect, the images have their axes, and the places that were chosen in the meantime                             | Lose the connection with three such images, and choose a time meanwhile.                   | All images are there again, with the values of their axes and places.                                                                          |
| A workspace on the server restores the axes, their places, the channel map, the played axis, and a moment of another place | Save and open a workspace of four such images.                                             | All of it comes back, and the moment is made again at its own energy.                                                                          |

## Run

```sh
npm test -- --project=test-group5 tests/ImageAxes.spec.ts
```
