# Shown plane test plan

**Source:** [`tests/ShownPlane.spec.ts`](../tests/ShownPlane.spec.ts) · **Cases:** 10 · **Project:** `test-group3`

The plane that the user chose, the one that the backend was asked for and the one on the screen can differ for a moment. The tests hold the answers of the backend, so that the moment lasts, and change the image in it.

## Setup and checks

- `iquv.fits` has 2^channel × (1 + y / 16) times 1 to 4 for its Stokes, so the gray of the picture and the largest value of the histogram tell their planes. The tests do not trust the channel that the app names.
- At the end, the value at the cursor shows that the backend is at the same plane as the screen.
- A watcher reads the picture and the histogram in each frame of the browser.

## Cases

| Case | Name                    | What it checks                                                                                                                                                      |
| ---: | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1–2 | Going back              | Choose another channel, or channel and Stokes, and go back before it arrives. The late frame is never shown, the backend goes back too, and it can be chosen again. |
|  3–4 | Another choice          | Choose another plane before the first one arrives. Only the last one is shown.                                                                                      |
|    5 | Another Stokes          | Choose another Stokes of the same channel, and change the bias while it is on its way. The old picture stays until the new one is there, and no frame is empty.     |
|    6 | Buttons of the Animator | Choose two planes in a row and press First, Last or Play before the second one is asked for. The second choice counts.                                              |
|    7 | Mask                    | Set a mask while a channel is on its way. The mask counts for it and for channels whose tiles were here before.                                                     |
|    8 | Playback that stops     | Stop while frames are on their way, three times. The picture, the histogram and the backend are at the chosen channel.                                              |
|    9 | Lost connection         | Lose the connection while a channel is on its way. It is shown after the reconnect, and the next channel works.                                                     |
|   10 | Color blending          | Two matched layers and a flat one. No moment has the old channel of one layer with the new one of the other. A layer can be missing for a moment.                   |

## Run

```sh
npm test -- --project=test-group3 tests/ShownPlane.spec.ts
```
