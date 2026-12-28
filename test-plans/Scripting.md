# Scripting test plan

**Source:** [`tests/Scripting.spec.ts`](../tests/Scripting.spec.ts) · **Cases:** 5 · **Project:** `test-group5`

The tests send the requests of a script over HTTP to `/api/scripting/action`. The backends of the tests start with `--enable_scripting`.

| Test                                                                                               | Actions                                                                                                                                           | Expected result                                                                                                                                        |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The analysis jobs give the values of the widgets, also of a channel and a shape that nothing shows | Show statistics, a histogram, a spectrum and a line profile. Ask for each with a job, and then with another channel, a channel range and a shape. | The first values are those of the widgets, and the others are those that the fixture has. The images, regions, widgets and shown values do not change. |
| Moment images, a PV image and a fit come from the plane that the script names                      | Start the jobs with another channel and Stokes than the image shows.                                                                              | The values tell the plane. The answers name the images, which are open, and the source shows its first plane.                                          |
| The answers say with a code what went wrong                                                        | Send a wrong method, path, job, image, region, channel and session.                                                                               | Each JSON has the right code, and a message without it. No job starts.                                                                                 |
| A cancel, a closed image and a lost connection end a job, each with its code                       | Hold the moment request and cancel the job, close the image, or reconnect.                                                                        | The state of each job names the reason and the code. The backend gets the cancel, no image is added, and the jobs are still known after the reconnect. |
| A moment that cannot be made is named beside the images of the others                              | Replace one image in the answer of the backend by an error.                                                                                       | The job is done, with one image, and `failedMoments` and the notes name the other.                                                                     |

## Coverage boundary

carta-python itself and the access token are not used. Unit tests cover the checks of the settings.

## Run

```sh
npm test -- --project=test-group5 tests/Scripting.spec.ts
```
