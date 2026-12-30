# WindowLayout test plan

**Source:** [`tests/WindowLayout.spec.ts`](../tests/WindowLayout.spec.ts) · **Cases:** 17

The layout of the windows of widgets and dialogs, as the browser draws it.

## Setup and checks

- Open a cube with four polarizations and a catalog.
- Each control and each text is whole, in every tab. A list is wide enough to show its value, or at least 60 px wide. Rows that fade at their end, tables, tabs and long texts can be scrolled and are left out.
- `tooNarrow` lists the widgets whose row of lists does not fit at the least width. Their case fails when it fits again.
- The dialogs for hotkeys, for sharing a workspace, for workspaces, axes, regions and polarizations are not opened.

## Cases

| Case                                                                                      | Action                                                                          | Expected result                                                                           |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [Every widget is tested here](../tests/WindowLayout.spec.ts)                              | Read the types of the widgets that the toolbar opens.                           | They are the types in the test.                                                           |
| [The content of each of the 15 widgets fits in its window](../tests/WindowLayout.spec.ts) | One case for each widget: open it, then drag its right edge to its least width. | Nothing is cut. The same holds at the least width, except for the widgets in `tooNarrow`. |
| [The content of each dialog fits, also at its least width](../tests/WindowLayout.spec.ts) | Open 11 dialogs one after another, each at its first and its least width.       | Nothing is cut.                                                                           |
