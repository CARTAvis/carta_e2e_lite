# PopoutScreens test plan

**Source:** [`tests/PopoutScreens.spec.ts`](../tests/PopoutScreens.spec.ts) · **Cases:** 2

The browser simulates two screens beside each other, of 1280 × 800 and 1920 × 1080 px, with `--screen-info`. Headless Chromium only: a visible browser uses the real screens.

## Cases

| Test                                                    | Action                                                                                                                                                                                                                       | Expected result                                                                                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows open on the screen of the main window           | Pop out the image viewer and the Render Configuration with the main window on the first screen, partly past its edge, and on the second screen.                                                                              | Each window is completely on the screen of the main window.                                                                                                           |
| The settings follow a widget to another screen and back | Open the settings of a popped-out Render Configuration on the screen of the main window. Move its window to the second screen, and open the settings again. Close them, open them again, and close the window of the widget. | The panel first floats in the main window, then has its own window on the second screen. Its close button closes it. It goes back to the main window with the widget. |
