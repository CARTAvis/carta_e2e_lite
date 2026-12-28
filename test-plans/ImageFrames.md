# Image frames test plan

**Source:** [`tests/ImageFrames.spec.ts`](../tests/ImageFrames.spec.ts) · **Cases:** 8 · **Project:** `test-group3`

The backend sends the tiles, the histogram, the contours and the vectors of one channel as a frame (FRAME_SYNC at its start and its end). The frontend shows a frame when all of it is there.

## Setup and checks

- The values of `cube.fits` and of Stokes I of `iquv.fits` are 2^channel × (1 + y / 16) in most columns. So the data itself tells the channel: a contour at 1.5 × 2^channel crosses the middle only in that channel, the largest vector is 1.844 × 2^channel, and the gray level of the picture gives the value.
- `broken-channel.fits` is made by [`create-broken-channel.mjs`](../test_data/create-broken-channel.mjs): 5 channels compressed with GZIP, with damaged data in channel 2. The file opens, but this channel cannot be read.
- During playback a watcher in the page reads the images, the contours and the vectors in each frame of the browser.
- The channel map is in [ChannelMap](./ChannelMap.md), and tiles that arrive late are in [ImageViewer](./ImageViewer.md).

## Cases

| Case | Name                            | What it checks                                                                                                                                                                                                              |
| ---: | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | Playback together               | Two matched images with contours and vectors, in a loop, while the view zooms and moves, and after a stop and a new start. No moment shows parts of different channels. After each stop the picture is that of the channel. |
|    2 | Playback out of view            | Move the images out of view while they play. The playback goes on for 15 steps, and the images are right when they are back.                                                                                                |
|    3 | Broken channel                  | Go to channel 2 of `broken-channel.fits`. A message names the image and the channel, and nothing of the earlier channel stays. The next channels work. Another try says it again.                                           |
|    4 | Playback over a broken channel  | The playback goes through channel 2 for several loops, without a message for each frame, and the next channel works.                                                                                                        |
|  5–6 | Failed contours, failed vectors | After the first part of channel 1, a part says that the calculation failed. All contours or vectors go, the log has the reason, and the next channel has them again.                                                        |
|    7 | Quick changes                   | Six changes of the channel at once, three times. The picture, the contours and the vectors are those of the last one, and no tile is still expected.                                                                        |
|    8 | Channels that were shown        | Going back to three earlier channels asks for no tiles, and each frame that the backend started has ended.                                                                                                                  |

## Run

```sh
npm test -- --project=test-group3 tests/ImageFrames.spec.ts
```
