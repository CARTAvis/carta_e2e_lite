# WindowLayout test plan

**Source:** [`tests/WindowLayout.spec.ts`](../tests/WindowLayout.spec.ts) · **Cases:** 17

The layout of the windows of widgets and dialogs, as the browser draws it.

## Setup and checks

- Open a cube with four polarizations and a catalog.
- Each control and each text is whole, in every tab. A list is wide enough to show its value, or at least 60 px wide. Rows that fade at their end, tables, tabs and long texts can be scrolled and are left out.
- At the least width of a window, content may be out of view if it can be scrolled to and its side fades out.
- The dialogs for hotkeys, for sharing a workspace, for workspaces, axes, regions and polarizations are not opened.

## Cases

| Case                                                                                      | Action                                                                          | Expected result                                                                     |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Every widget is tested here](../tests/WindowLayout.spec.ts)                              | Read the types of the widgets that the toolbar opens.                           | They are the types in the test.                                                     |
| [The content of each of the 15 widgets fits in its window](../tests/WindowLayout.spec.ts) | One case for each widget: open it, then drag its right edge to its least width. | Nothing is cut. At the least width, content that is out of view can be scrolled to. |
| [The content of each dialog fits, also at its least width](../tests/WindowLayout.spec.ts) | Open 11 dialogs one after another, each at its first and its least width.       | Nothing is cut.                                                                     |
