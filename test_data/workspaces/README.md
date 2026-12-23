# Workspace fixtures

`workspace-stream.vot` has 125 deterministic sky sources and five columns, derived from the lightweight catalog fixture. Its row count crosses CARTA's 50-row initial preview and later chunks so Workspace tests can check loaded-row persistence and plots that depend on hidden columns.

`node test_data/create.mjs` regenerates it, after `catalogs/catalog-sky.vot`, which it is made from. To regenerate only these files:

```sh
node test_data/workspaces/generate.mjs
```

Use it with `catalogs/catalog-image.fits`. Names are unique (`Source-0` through `Source-124`), Flux is 1 through 125, Size is 4, and every source is at RA 180.001 degrees, Dec -30.001 degrees. Workspace JSON fixtures and online responses are constructed per test in `tests/Workspace.spec.ts` so they cannot change an existing user's saved workspace. The selection-limit test generates its 100,001 rows in memory and does not store a large fixture on disk.

The same script writes two small catalogs for the flows in `tests/WorkspaceCatalogFlow.spec.ts`, also for `catalogs/catalog-image.fits` (16×16 SIN, CRVAL 180°, −30°, CDELT 0.001°). Their positions come from an inverse SIN projection of the 0-based pixels below.

- `workspace-linked.vot` has 40 sources with Name, RAJ2000, DEJ2000, Flux, Size and Mag. Source `L-ii` is at pixel (1 + 2 (i mod 8), 1 + 3 floor(i / 8)). Flux is 10 + (i mod 19), Size is 1 for the first four sources and 2 + (i mod 5) after, and Mag is 20 − i/4. Sources 33 and 39 are the exceptions: Flux 100 and 99, which puts them alone in the top histogram bin, and Mag 5.5 and 5.25, which puts them last when Mag is sorted in descending order.
- `workspace-mapping.vot` has four sources with Name, RA, Dec, Major, Temp and PA, at pixels (3, 3), (12, 3), (3, 12) and (12, 12). Major (1, 3, 2, 4), Temp (30, 10, 40, 20) and PA (2, 0, 16, 1) order them in three different ways.
