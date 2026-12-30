# LongNames test plan

**Source:** [`tests/LongNames.spec.ts`](../tests/LongNames.spec.ts) · **Cases:** 1

Long file names in the widgets and dialogs.

## Setup and checks

- Copy `cube.fits` to a file whose name has 180 characters, and open it 12 times. The copy is deleted afterwards.

## Cases

| Case                                                                                                   | Action                                            | Expected result                                                          |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------ |
| [Many images with long names do not push other content out of the windows](../tests/LongNames.spec.ts) | Open 15 widgets and 11 dialogs one after another. | The page does not scroll to the side, and nothing in the windows is cut. |
