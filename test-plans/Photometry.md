# Photometry test plan

**Source:** [`tests/Photometry.spec.ts`](../tests/Photometry.spec.ts) · **Cases:** 4

The photometry widget with one image. `test_data/camera-star.fits`, from `create-camera-star.mjs`, has a star with a known sum on a sky with a known noise, and no beam and no coordinates of the sky. So the expected values do not depend on the backend. [LightCurve](./LightCurve.md) has the tests with a time series. The tests need a backend that measures apertures (carta-protobuf `dev-rust`), and knows them in the workspace schema.

## Cases

| Case                                                                                      | Action                                                                                                                       | Expected result                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A star in an image without a beam is an aperture with a ring, which the image shows       | Draw a circle one pixel beside the star, and open the widget. Then type the gain in the settings.                            | The method is `Automatic (aperture)`. The sum is that of the star, and the background that of the sky. The image shows the aperture around the star, and the ring at 1.5 and 2.5 times its size. The gain of the header is a hint. With a typed one, the error has the noise of the photons, and the warning goes away. |
| The background of an aperture can be a region, or stay in the sum, also after a workspace | Choose the background `None`, and then `A region` with the statistic `Mean`. Save a workspace, and open it in a new session. | Without a background, the sum has the sky. Without a chosen region, the status line asks for it. After the workspace, the settings and the value are the same.                                                                                                                                                          |
| An image with a beam has a point source, and a computed polarization says what to measure | Open an image with I, Q, U and V, and choose `Plinear`, also with the method `Aperture`.                                     | The method is `Automatic (point source)`. The status line and the icon in the row say to measure Q and U.                                                                                                                                                                                                               |
| The widget docked in the layout keeps its measurement, its settings and the drawing       | Drag the pin of the widget onto another one in the layout. Open its settings, and make the ring larger.                      | The value and the circles on the image stay. The image shows the new ring.                                                                                                                                                                                                                                              |

## Run

```sh
npm test -- --project=test-group5 tests/Photometry.spec.ts
```
