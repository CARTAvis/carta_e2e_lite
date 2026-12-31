# SettingsPanels test plan

**Source:** [`tests/SettingsPanels.spec.ts`](../tests/SettingsPanels.spec.ts) · **Cases:** 11

The layout of the settings windows of the widgets, as the browser draws it.

## Setup and checks

- Open a cube with four polarizations and a catalog, then the settings of one widget.
- Go through every tab that can be opened. Each control and each text is whole, and at least 15 px away from the left and right edges of the window. Texts that end in an ellipsis and the tabs themselves are left out.
- At the least width of the window, content may be out of view if it can be scrolled to and its side fades out.
- Conditional controls, such as those of the Conversion tab of the image view, are not opened.

## Cases

| Case                                                                                                                                                                                                            | Action                                                                                                  | Expected result                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Every widget with settings is tested here](../tests/SettingsPanels.spec.ts)                                                                                                                                    | Read the types of the widgets that have a settings button.                                              | They are the types in the test.                                                                                                                         |
| [The settings of image-view, spatial-profiler, spectral-profiler, histogram, render-config, stokes, catalog-overlay, layer-list, light-curve and animator fit in their window](../tests/SettingsPanels.spec.ts) | One case for each widget: open its settings, then drag the right edge of the window to its least width. | Nothing is cut or too near to the edges at the first width. At the least width, content that is out of view can be scrolled to, and its side fades out. |
