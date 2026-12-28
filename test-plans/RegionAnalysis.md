# Region analysis test plan

**Source:** [`tests/RegionAnalysis.spec.ts`](../tests/RegionAnalysis.spec.ts) · **Cases:** 10 · **Project:** `test-group3`

The results of regions: statistics, histograms, spectral and line profiles. The frontend asks for each calculation with one live REGION_ANALYSIS, keeps the complete results, and gives the regions their IDs.

## Setup and checks

- `cube.fits` has 2^channel × (1 + y / 16) outside of the columns 1 and 2, `matching-cube.fits` twice that, and the Stokes I, Q, U and V of `iquv.fits` are 1, 2, 3 and 4 times it. The expected numbers come from these formulas, with a relative tolerance of 1e-6.
- `polarization-means.fits` is made by [`create-polarization-means.mjs`](../test_data/create-polarization-means.mjs). Two pixels have Q = 6, U = 0 and Q = 0, U = 8, times the channel number from 1.
- `BackendGate` records the requests and can hold the results, so that a case can tell a kept result from a new one.
- The name of the mean of the components is not final. It is in the constant `MEAN_OF_COMPONENTS`.
- The cancel of a cube histogram is in [AnalysisWidgets](./AnalysisWidgets.md), and the results after a reconnect are in [BackendConnection](./BackendConnection.md).

## Cases

| Case | Name                       | What it checks                                                                                                                                                                                                                                                               |
| ---: | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | Dragged region             | Hold a rectangle at two places without a drop. The statistics, the histogram and the spectral profile are those of the shape at that place, and the requests are drafts. After the drop they are those of the final shape, and the last request of each kind is not a draft. |
|    2 | Playback                   | The statistics follow the playback. Then the results are held: a caption names the channel of the statistics. After a stop the statistics are those of the shown channel, and the caption is gone. No other request was needed.                                              |
|    3 | Two polarizations          | Two Statistics widgets show Q and V of one region, with an analysis each. Both follow the channel without another request.                                                                                                                                                   |
|    4 | Matched image              | A rectangle of `cube.fits` gives the statistics of the matched `matching-cube.fits` at the same place on the sky, also after a move. The request names the image that the shape is in.                                                                                       |
|    5 | Two line widths            | Two lines at the same place with the widths 1 and 3 have different profiles. Back to an earlier width sends no request.                                                                                                                                                      |
|    6 | Mean of the components     | Plinear of the two pixels: the mean is 7 and that of the components is 5, in the Statistics widget and in the Spectral Profiler. A Stokes parameter of the file does not have it.                                                                                            |
|    7 | Earlier results            | Back to an earlier channel, shape and polarization while the results are held: the numbers are there, and no request was sent.                                                                                                                                               |
|    8 | Statistics from a spectrum | With a complete spectrum the analysis of the statistics is cancelled. Another channel sends no request and shows the numbers that the backend gave for it before, with a relative tolerance of 1e-9.                                                                         |
|    9 | Image opened again         | Close an image, write twice the values into its file and open it again. The same region has the new values.                                                                                                                                                                  |
|   10 | IDs                        | A drawn, a pasted and two imported regions have the IDs 1 to 4 at once. The ID of a deleted region is not used again, and a workspace gives the regions back with their IDs.                                                                                                 |

## Run

```sh
npm test -- --project=test-group3 tests/RegionAnalysis.spec.ts
```
