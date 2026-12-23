# Workspace online catalog test plan

**Source:** [`tests/WorkspaceOnlineCatalog.spec.ts`](../tests/WorkspaceOnlineCatalog.spec.ts) · **Cases:** 3 · **Project:** `test-group2`

The filter of an online catalog after a filtered column is hidden (W7d). The test answers every SIMBAD request (`**/sim-tap/sync?**`) with five sources, so it does not use the internet. The workspace is saved to the worker's real backend.

## Setup and checks

- Sources A–E with columns `ra`, `dec`, `main_id`, `f1` and `f2`. `f1 >= 3` keeps A, C and E. `f2 >= 3` keeps B, C and E. Both keep C and E. The expected IDs are computed from these values.
- The query goes through the Online Data Query dialog on `catalogs/catalog-image.fits`. The table shows `ra`, `dec` and `main_id` of an online catalog, so the case shows `f1` and `f2` with their Display switches.
- The rows are read from the table: their number from "Showing 1 to N", and their IDs from `main_id`.

## Cases

| Case | Name                               | What it checks                                                                                                                                                                                                                                                                                            |
| ---: | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | Hide a filtered column             | Apply `>=3` on `f1` and `f2`: C, E. Hiding `dec` changes nothing. Hiding `f1` without Apply filter gives B, C, E (soft checks, so the save and restore still run). The saved catalog is a SIMBAD query that shows `ra`, `dec`, `main_id` and `f2`. A new session opens it with those columns and B, C, E. |
|    2 | Typed, then show a column          | Hide `f2`, type `>=3` on `f1` without Apply filter, select C, then show `f2`. The rows (A–E), the selection, the typed filter and Apply filter are as before (review F2). The overlay is attached, not checked: the overlay of the queried catalog is not drawn in this setup, on any build.              |
|    3 | Typed, then hide an applied column | Apply `>=3` on `f2` (B, C, E), select C, type `>=3` on `f1` without Apply filter, then hide `f2`. The applied filter of `f2` is dropped and the typed one is not applied: A–E, no selection, the typed text kept, Apply filter enabled. Showing `f2` again gives B, C, E.                                 |
