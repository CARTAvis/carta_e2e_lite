# ClipRules test plan

**Source:** [`tests/ClipRules.spec.ts`](../tests/ClipRules.spec.ts) · **Cases:** 1

| Test                                                                  | What it checks                                                                                                                                                                     |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auto and ZScale choose the scaling and the clip range of each channel | `Auto` uses asinh for a channel with a bright pixel and linear for one with noise only, and follows the channel. `ZScale` is linear around the median. A percentile ends the rule. |

The noise of `test_data/clip-rules.fits` has a known median and quartile, so the test calculates the expected ranges itself.
