# RasterDisplay test plan

**Source:** [`tests/RasterDisplay.spec.ts`](../tests/RasterDisplay.spec.ts) · **Cases:** 5

| Test                                                                             | What it checks                                                                                                                                                                            |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Divides a colormap into steps, in the image and in the colorbar                  | Four colors for a ramp, each in eight of the 32 columns, by the rendered RGB. A wrong number is put back, and an empty field is smooth again.                                             |
| Matches the raster scaling between units, and refuses units without a conversion | The clip range of an image in K is that of the reference in Jy/beam times the factor, in both directions. An image in counts cannot be matched, says why, and is left out by "match all". |
| Shows a colorbar beside the QU plot, also in the exported picture                | The colorbar has many colors, the exported PNG is wider by the colorbar, and the setting hides both.                                                                                      |
| Shows the pixel values on a logarithmic axis, and moves the clip lines on it     | The setting asks for other bins and leaves the clip range as it is. A click in the middle of the axis sets a small value, where a linear axis has about 50.                               |
| Shows the steps of a colormap in each channel of a channel map                   | A picture of four channels with three colors.                                                                                                                                             |

`test_data/create-units.mjs` makes the same ramp in three units, with one channel at 100 GHz and a beam of 2 arcsec.
