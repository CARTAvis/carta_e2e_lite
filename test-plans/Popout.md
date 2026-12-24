# Popout test plan

**Source:** [`tests/Popout.spec.ts`](../tests/Popout.spec.ts) · **Cases:** 11

Widgets shown in their own browser window. The popped-out image viewer itself is covered in [ViewerWorkspace](./ViewerWorkspace.md) and [ImageViewer](./ImageViewer.md).

## Cases

| Test                                                                    | Action                                                                                                                    | Expected result                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Every widget pops out from floating and returns when its window closes  | Load `cube.fits`. Open each of the 14 widgets of the Widgets menu, pop it out and close its window with its close button. | The widget shows in the new window and leaves the main one, then floats again. No page error.             |
| A docked widget pops out, blocks saving, and docks back in its place    | Pop out the docked Render Configuration, then close its window.                                                           | The workspace save blocker names the popped-out widget. Every tab returns to its tabset and order.        |
| The close button of a popped-out image viewer docks it back             | Pop out the image viewer and click the close button of its window.                                                        | The window closes, and the viewer is in the main window without that button.                              |
| The other widgets keep their sizes while the image viewer is popped out | Pop out the image viewer, then close its window.                                                                          | A message fills the empty space, and the other widgets do not move. The viewer returns with its old size. |
| A dropdown closes after a choice, on an outside click and on Escape     | Use the colormap dropdown of a popped-out Render Configuration.                                                           | The choice reaches the image, and the dropdown closes each time.                                          |
| The color picker follows a drag and closes on an outside click          | Drag in the NaN color picker of a popped-out Render Configuration.                                                        | The color follows the drag, stops at the release, and the picker closes.                                  |
| Table columns resize, and a selected row copies                         | Drag a column border of a popped-out Image List, then select the row and copy it.                                         | The column is wider, and the clipboard holds the row.                                                     |
| Copy takes the highlighted text of the window, not the region           | Focus a region, highlight a Log entry in its window, and copy.                                                            | The clipboard holds the text, and no region is copied.                                                    |
| A shortcut acts once with two widgets in one window                     | Put the Animator beside a popped-out Render Configuration, and press the next channel shortcut.                           | The channel goes up by one.                                                                               |
| A catalog and its plot pop out and return with their data               | Pop out a Catalog widget of 5 sources, and then its histogram.                                                            | The table and the plot show in the window, and again in the main window.                                  |
| A PV preview pops out and returns with its image                        | Preview a line cut of `cube.fits`, and pop out the preview.                                                               | The preview image shows in the window, and again in the main window.                                      |

## Run

```sh
npm test -- --project=test-group2 tests/Popout.spec.ts
```
