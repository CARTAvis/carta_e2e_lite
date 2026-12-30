# Contrast test plan

**Source:** [`tests/Contrast.spec.ts`](../tests/Contrast.spec.ts) · **Cases:** 3

The contrast of texts with their background, by the rule of WCAG AA, as axe-core computes it.

## Setup and checks

- Disabled controls are left out, as the rule says.
- Texts that are drawn on a canvas, such as those of plots and images, are not checked.
- `known` lists the pairs of colors that are too close today. A pair that is no longer found fails the test, so that it is removed.

## Cases

| Case                                                                     | Action                                                         | Expected result                    |
| ------------------------------------------------------------------------ | -------------------------------------------------------------- | ---------------------------------- |
| [The check finds a text that is hard to read](../tests/Contrast.spec.ts) | Add a light gray text on white.                                | The check reports it.              |
| [Texts can be read in the light theme](../tests/Contrast.spec.ts)        | Check the main window, 15 widgets and 11 dialogs in every tab. | Only the known pairs are reported. |
| [Texts can be read in the dark theme](../tests/Contrast.spec.ts)         | As above in the dark theme.                                    | Only the known pairs are reported. |
