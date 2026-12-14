import { expect, test, type Locator, type Page } from '../fixtures';
import { load } from '../utilities';
import {
    catalog,
    catalogDirectory,
    choose,
    closeCatalogSettings,
    expectBackendStoresUserData,
    importCatalog,
    newSession,
    PreferenceStore,
    start,
} from './helpers/workspace';
import {
    openFromBackend,
    SavedNames,
    saveToBackend,
} from './helpers/workspaceBackend';
import {
    FLOW_PATHS,
    FlowRecorder,
    openUntouched,
    readApp,
    saveThroughUi,
    useFlowPage,
} from './helpers/workspaceFlow';

const workspacesDirectory = catalogDirectory.replace(/catalogs$/, 'workspaces');
const LINKED = 'workspace-linked.vot';
const OTHER = 'catalog-sky.vot';

// workspace-linked.vot, as test_data/workspaces/generate.mjs writes it. Source i sits at the
// 0-based pixel (1 + 2 (i mod 8), 1 + 3 floor(i / 8)) of catalog-image.fits.
const linked = Array.from({ length: 40 }, (_, i) => ({
    name: `L-${String(i).padStart(2, '0')}`,
    x: 1 + 2 * (i % 8),
    y: 1 + 3 * Math.floor(i / 8),
    flux: i === 33 ? 100 : i === 39 ? 99 : 10 + (i % 19),
    size: i < 4 ? 1 : 2 + (i % 5),
    mag: i === 33 ? 5.5 : i === 39 ? 5.25 : 20 - i / 4,
}));
/** The sources that the Size >= 2 filter keeps. */
const kept = linked.filter((source) => source.size >= 2);
/**
 * The sources in the top Flux bin. The histogram of the 36 kept sources has ceil(sqrt(36)) = 6
 * bins from the smallest Flux to the largest, so the top bin holds only the two outliers.
 */
const fluxMin = Math.min(...kept.map((source) => source.flux));
const topBin = kept.filter(
    (source) => source.flux >= fluxMin + (5 * (100 - fluxMin)) / 6,
);
const topBinNames = topBin.map((source) => source.name);
/** The colors that CARTA draws sources, selected sources and histogram bars with. */
const SOURCE_RGB = [0, 163, 150];
const SELECTED_RGB = [172, 47, 51];
const BAR_RGB = [33, 93, 176];
/**
 * The tolerance of a color compared by hue, as each channel divided by the largest one. A pixel of
 * at least half alpha reads back within 1 of each channel, which moves a ratio by less than 0.01.
 * The nearest other color in these scenes, the Viridis teal (49, 104, 142), differs from the source
 * color by 0.35 in the red ratio. So 0.05 keeps the colors apart.
 */
const HUE_TOLERANCE = 0.05;
/**
 * The tolerance of the mean color of the solid pixels of a mark, in each channel. Solid pixels have
 * the color they were drawn with, within the rounding of 1. The nearest two colors that a mark can
 * have here, the Viridis stops (49, 104, 142) and (68, 1, 84), differ by 58 or more in a channel.
 */
const COLOR_TOLERANCE = 4;

/** The statistic line that a plot shows for the Mag column of `sources`, from the fixture values. */
function magStatistic(sources: typeof linked) {
    const values = sources.map((source) => source.mag);
    const n = values.length;
    const mean = values.reduce((a, b) => a + b, 0) / n;
    const std = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
    const rms = Math.sqrt(values.reduce((a, b) => a + b * b, 0) / n);
    // CARTA prints each value with toExponential(4).
    const e = (value: number) => value.toExponential(4);
    return `Mag - count: ${n}, valid count: ${n}, mean: ${e(mean)}, rms: ${e(rms)}, stddev: ${e(std)}, min: ${e(Math.min(...values))}, max: ${e(Math.max(...values))}`;
}

const plot = (page: Page, type: 'histogram' | 'scatter') =>
    page.getByTestId(`catalog-${type}-plot`);
/** The header title of a floating or docked plot widget, found by the plot type it names. */
const plotTitle = (page: Page, type: string) =>
    page
        .locator('[data-testid^="catalog-plot-"][data-testid$="-header-title"]')
        .filter({ hasText: new RegExp(`^Catalog ${type}`) })
        .first();
/** The widget of a plot, found by its plot type, not by its widget number. */
const plotWidget = (page: Page, type: 'histogram' | 'scatter') =>
    page.locator('.catalog-plot').filter({ has: plot(page, type) });

/**
 * The linked catalog as the stores keep it: values only, never references to the stores. Names
 * come from the Name column of the rows that the catalog holds.
 */
function readLinked(app: any) {
    const store = app.catalogStore;
    return [...store.catalogProfileStores.entries()].map(
        ([id, profile]: any) => {
            const display = store.getCatalogDisplayStore(id);
            const names = profile.rows.data.get(0)?.data ?? [];
            const selected: number[] = Array.from(profile.selectedPointIndices);
            return {
                id,
                file: profile.catalogInfo.fileInfo.name,
                selectedNames: selected.map((index) => names[index]).sort(),
                showingSelectedOnly: display.isShowingSelectedData,
                hasOverlay: display.hasPlottedImageOverlay,
                overlayPoints:
                    store.catalogGLData?.get?.(id)?.dataPoints?.length,
                sorting: (({ columnName, sortingType }: any) =>
                    columnName ? [columnName, sortingType] : null)(
                    profile.toTableConfig().sorting ?? {},
                ),
                rows: names.length,
            };
        },
    );
}
/** The state of the linked catalog. */
async function linkedState(page: Page) {
    return (await readApp(page, readLinked)).find(
        (c: any) => c.file === LINKED,
    )!;
}
/** The plots of W1: each one's catalog, type and columns. */
function readPlots(app: any) {
    // The catalog of each plot, by the file name: the runtime IDs differ between sessions.
    const files = new Map<string, string | null>();
    for (const state of app.catalogStore.widgetBindings.plots.values())
        for (const [fileId, widgetId] of state.plotWidgetIds)
            files.set(
                widgetId,
                app.catalogStore.catalogProfileStores.get(fileId)?.catalogInfo
                    .fileInfo.name ?? null,
            );
    return [...app.widgetsStore.catalogPlotWidgets.entries()]
        .map(([widgetId, widget]: any) => ({
            file: files.get(widgetId) ?? null,
            plotType: widget.plotType,
            x: widget.xColumnName,
            y: widget.yColumnName ?? null,
            statistic: widget.statisticColumnName,
            statisticText: widget.statisticString,
        }))
        .sort((a: any, b: any) => a.plotType.localeCompare(b.plotType));
}
/** Both plots of the W1 scene show the linked catalog, Flux against Size with Mag, and Flux. */
const PLOTS = [
    {
        file: LINKED,
        plotType: '2D scatter',
        x: 'Flux',
        y: 'Size',
        statistic: 'Mag',
    },
    {
        file: LINKED,
        plotType: 'Histogram',
        x: 'Flux',
        y: null,
        statistic: 'None',
    },
];

/** Each table row on screen: its Name cell text, whether it shows as selected, and whether all of it is inside the table viewport, below the column headers. */
async function tableRows(table: Locator) {
    return table.evaluate((widget) =>
        [...widget.querySelectorAll('[data-testid]')]
            .filter((element) =>
                /^filterable-table-\d+-0$/.test(
                    element.getAttribute('data-testid')!,
                ),
            )
            .map((element) => {
                const cell = element.closest('.bp6-table-cell')!;
                const quadrant = element.closest('.bp6-table-quadrant')!;
                const view = (
                    quadrant.querySelector(
                        '.bp6-table-quadrant-scroll-container',
                    ) ?? quadrant
                ).getBoundingClientRect();
                const box = cell.getBoundingClientRect();
                // The column headers stay on top of the rows that scroll under them.
                const headers = [
                    ...cell
                        .closest('.bp6-table-container')!
                        .querySelectorAll('.bp6-table-column-headers'),
                ].map((header) => header.getBoundingClientRect().bottom);
                const top = Math.max(view.top, ...headers);
                return {
                    name: element.textContent,
                    selected: cell.classList.contains('bp6-intent-danger'),
                    inView:
                        quadrant.classList.contains(
                            'bp6-table-quadrant-main',
                        ) &&
                        box.height > 0 &&
                        box.top >= top - 1 &&
                        box.bottom <= view.bottom + 1,
                };
            })
            .filter((row) => row.inView),
    );
}

/** How many pixels of `rgb` the catalog canvas has within `radius` canvas pixels of each image pixel. */
async function overlayColorAt(
    page: Page,
    points: { x: number; y: number }[],
    rgb: number[],
    radius = 10,
) {
    return page.evaluate(
        ({ points, rgb, radius, hueTolerance }) => {
            const app = (window as any).app;
            const view = app.activeFrame.requiredFrameView;
            const source = document.querySelector(
                '#catalog-canvas',
            ) as HTMLCanvasElement;
            const canvas = document.createElement('canvas');
            canvas.width = source.width;
            canvas.height = source.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            );
            const top = Math.max(...rgb);
            // The soft edge of a mark reads back with its alpha. Count only pixels of at least
            // half alpha, and compare colors scaled to their largest channel.
            const sameHue = (i: number) => {
                const m = Math.max(data[i], data[i + 1], data[i + 2]);
                return (
                    data[i + 3] >= 128 &&
                    m > 0 &&
                    [0, 1, 2].every(
                        (c) =>
                            Math.abs(data[i + c] / m - rgb[c] / top) <=
                            hueTolerance,
                    )
                );
            };
            return points.map(({ x, y }) => {
                // The frame view puts pixel centers on whole numbers.
                const cx = Math.round(
                    ((x - view.xMin) / (view.xMax - view.xMin)) * width,
                );
                const cy = Math.round(
                    (1 - (y - view.yMin) / (view.yMax - view.yMin)) * height,
                );
                let count = 0;
                for (
                    let py = Math.max(0, cy - radius);
                    py <= Math.min(height - 1, cy + radius);
                    py++
                )
                    for (
                        let px = Math.max(0, cx - radius);
                        px <= Math.min(width - 1, cx + radius);
                        px++
                    ) {
                        const i = (py * width + px) * 4;
                        if (data[i + 3] && sameHue(i)) count++;
                    }
                return count;
            });
        },
        {
            points: points.map(({ x, y }) => ({ x, y })),
            rgb,
            radius,
            hueTolerance: HUE_TOLERANCE,
        },
    );
}
/**
 * How many pixels of `rgb` the canvases of a plot have. The scatter draws its points in a WebGL
 * canvas, so compare colors scaled to their largest channel. The tests use it only to wait for a
 * plot to be drawn. The checks read each bar and point with `plotPixels`.
 */
async function plotColorCount(
    page: Page,
    type: 'histogram' | 'scatter',
    rgb: number[],
) {
    return plot(page, type).evaluate((element, rgb) => {
        const top = Math.max(...rgb);
        let count = 0;
        for (const source of element.querySelectorAll('canvas')) {
            if (!source.width || !source.height) continue;
            const canvas = document.createElement('canvas');
            canvas.width = source.width;
            canvas.height = source.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const data = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            ).data;
            for (let i = 0; i < data.length; i += 4) {
                const m = Math.max(data[i], data[i + 1], data[i + 2]);
                if (
                    data[i + 3] &&
                    m > 0 &&
                    [0, 1, 2].every(
                        (c) => Math.abs(data[i + c] / m - rgb[c] / top) <= 0.15,
                    )
                )
                    count++;
            }
        }
        return count;
    }, rgb);
}
/**
 * The pixels of a catalog plot at points given in data units. The plot area comes from the plot
 * component. The x range comes from the caller, and so does the y range of a scatter. A histogram
 * uses the y axis of its chart. The canvases of the plot are drawn into one
 * image first, at their places on the screen, so the WebGL points of a scatter and its axes are
 * read together. Returns the [r, g, b, a] of the 5 x 5 pixels around each point, and whether the
 * point is on the edge of the plot area.
 */
async function plotPixels(
    page: Page,
    type: 'histogram' | 'scatter',
    points: { x: number; y: number }[],
    xRange: number[],
    yRange?: number[],
) {
    return plot(page, type).evaluate(
        (element, { type, points, xRange, yRange }) => {
            const key = Object.keys(element).find((k) =>
                k.startsWith('__reactFiber'),
            )!;
            let fiber = (element as any)[key];
            while (fiber && !fiber.stateNode?.histogramInteraction)
                fiber = fiber.return;
            const component = fiber?.stateNode;
            if (!component) throw new Error('No catalog plot component');
            const chart = component.histogramPlotRef;
            const area =
                type === 'histogram'
                    ? chart?.chartArea
                    : component.scatterChartArea;
            const canvases = [...element.querySelectorAll('canvas')].filter(
                (canvas) => canvas.width && canvas.height,
            );
            // The plot area is given in the pixels of the canvas that draws the bars or points.
            const reference =
                type === 'histogram'
                    ? chart?.canvas
                    : canvases.find((canvas) => !canvas.getContext('2d'));
            if (!area || !reference)
                throw new Error('The plot has no plot area');
            const origin = reference.getBoundingClientRect();
            const image = document.createElement('canvas');
            image.width = reference.width;
            image.height = reference.height;
            const context = image.getContext('2d')!;
            for (const canvas of canvases) {
                const box = canvas.getBoundingClientRect();
                context.drawImage(
                    canvas,
                    box.left - origin.left,
                    box.top - origin.top,
                );
            }
            const { data } = context.getImageData(
                0,
                0,
                image.width,
                image.height,
            );
            // Without `yRange`, use the y axis of the chart, which may be logarithmic.
            const log = !yRange && chart.scales.y.type === 'logarithmic';
            const f = log ? Math.log10 : (value: number) => value;
            const [yMin, yMax] = (
                yRange ?? [chart.scales.y.min, chart.scales.y.max]
            ).map(f);
            return points.map(({ x, y }) => {
                const px =
                    area.left +
                    ((x - xRange[0]) / (xRange[1] - xRange[0])) *
                        (area.right - area.left);
                const py =
                    area.top +
                    (1 - (f(y) - yMin) / (yMax - yMin)) *
                        (area.bottom - area.top);
                // A pixel i covers [i, i + 1), so the point is in pixel floor(p). A point within 3
                // pixels of the edge of the plot area is cut by the area, and the axis lines cover
                // most of it. Read such a point 1 pixel inside, and mark it.
                const cx = Math.min(
                    Math.max(Math.floor(px), Math.ceil(area.left) + 1),
                    Math.floor(area.right) - 2,
                );
                const cy = Math.min(
                    Math.max(Math.floor(py), Math.ceil(area.top) + 1),
                    Math.floor(area.bottom) - 2,
                );
                // The 5 x 5 pixels around the point: a whole point, or the inside of a bar.
                const pixels: number[][] = [];
                for (let dy = -2; dy <= 2; dy++)
                    for (let dx = -2; dx <= 2; dx++) {
                        const i = ((cy + dy) * image.width + cx + dx) * 4;
                        pixels.push([
                            data[i],
                            data[i + 1],
                            data[i + 2],
                            data[i + 3],
                        ]);
                    }
                const edge =
                    px < area.left + 3 ||
                    px > area.right - 3 ||
                    py < area.top + 3 ||
                    py > area.bottom - 3;
                return { pixels, edge };
            });
        },
        { type, points, xRange, yRange },
    );
}

/**
 * The inside of a filled bar or point has no anti-aliasing. Its color differs from the color it was
 * drawn with only by the rounding of the alpha round trip of the canvas: 1 for an alpha of 0.5, so
 * 2 leaves room. The selection red and the source blue differ by more than 80 in each channel.
 */
const INSIDE_TOLERANCE = 2;
/**
 * Names the color of the 5 x 5 pixels around a point: the color name that most of them have, other
 * than `none`, if at least 3 of them have it. A point is a circle 5 pixels across with soft
 * edges, so about 9 of its pixels have the full color, and a grid line of the plot can cover a
 * row and a column of them. A single pixel of the right color is not enough. A point on the edge
 * of the plot area that is not red is named `blue/edge` when 2 of its pixels have the blue hue. A pixel is `red` for
 * the selection color, `blue/<alpha>` for the bar or point color with its alpha to one decimal,
 * and `none` for anything else, such as a soft edge or a grid line.
 */
function plotColor({ pixels, edge }: { pixels: number[][]; edge: boolean }) {
    const votes = new Map<string, number>();
    for (const name of pixels.map(pixelColor))
        if (name !== 'none') votes.set(name, (votes.get(name) ?? 0) + 1);
    const [name, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [
        'none',
        0,
    ];
    // Name a point on the edge by its hue only: its alpha depends on how much of it is covered.
    if (count >= 3) return edge && name.startsWith('blue') ? 'blue/edge' : name;
    // Most of a point on the edge is under the axis lines. Its uncovered pixels have the hue of the
    // point at a lower alpha: name 2 of them `blue/edge`.
    const hue = (pixel: number[]) => {
        const top = Math.max(...pixel.slice(0, 3));
        return (
            pixel[3] > 0 &&
            top > 0 &&
            [0, 1, 2].every(
                (c) => Math.abs(pixel[c] / top - BAR_RGB[c] / 176) <= 0.05,
            )
        );
    };
    if (edge && pixels.filter(hue).length >= 2) return 'blue/edge';
    return 'none';
}
function pixelColor([r, g, b, a]: number[]) {
    const near = (rgb: number[]) =>
        Math.abs(r - rgb[0]) <= INSIDE_TOLERANCE &&
        Math.abs(g - rgb[1]) <= INSIDE_TOLERANCE &&
        Math.abs(b - rgb[2]) <= INSIDE_TOLERANCE;
    if (a >= 254 && near(SELECTED_RGB)) return 'red';
    if (a && near(BAR_RGB)) return `blue/${Math.round((a / 255) * 10) / 10}`;
    return 'none';
}

/**
 * Checks each bar of the Flux histogram of `sources` against the fixture. CARTA makes
 * ceil(sqrt(n)) equal bins over 1.001 times the Flux range. A bar with a selected source is red.
 * The other bars are blue, at half alpha while there is a selection. Above each bar, there is no
 * bar color.
 */
async function expectHistogramBars(
    page: Page,
    sources: typeof linked,
    selected: string[],
) {
    const flux = sources.map((source) => source.flux);
    const start = Math.min(...flux);
    const bins = Math.ceil(Math.sqrt(flux.length));
    const size = ((Math.max(...flux) - start) * 1.001) / bins;
    const counts = Array.from({ length: bins }, () => 0);
    const hasSelected = counts.map(() => false);
    for (const source of sources) {
        const bin = Math.min(
            Math.floor((source.flux - start) / size),
            bins - 1,
        );
        counts[bin]++;
        if (selected.includes(source.name)) hasSelected[bin] = true;
    }
    // The counts go on a logarithmic axis from 0.5, as CARTA draws a histogram by default. Read
    // each bar halfway up, on that axis, and 1.6 times its count above it, where that is on the
    // axis.
    const axis = await plot(page, 'histogram').evaluate((element) => {
        const key = Object.keys(element).find((k) =>
            k.startsWith('__reactFiber'),
        )!;
        let fiber = (element as any)[key];
        while (fiber && !fiber.stateNode?.histogramInteraction)
            fiber = fiber.return;
        const y = fiber?.stateNode?.histogramPlotRef?.scales?.y;
        return { type: y?.type, min: y?.min, max: y?.max };
    });
    expect({ type: axis.type, min: axis.min }, 'the count axis').toEqual({
        type: 'logarithmic',
        min: 0.5,
    });
    const hasAbove = counts.map((count) => count * 1.6 < axis.max);
    const pixels = await plotPixels(
        page,
        'histogram',
        counts.flatMap((count, bin) => [
            { x: start + (bin + 0.5) * size, y: Math.sqrt(0.5 * count) },
            { x: start + (bin + 0.5) * size, y: count * 1.6 },
        ]),
        [start, start + bins * size],
    );
    const unselected = selected.length ? 'blue/0.5' : 'blue/1';
    expect(
        counts.map((count, bin) => ({
            bin,
            count,
            inside: plotColor(pixels[2 * bin]),
            above: hasAbove[bin] ? plotColor(pixels[2 * bin + 1]) : 'not read',
        })),
        'the histogram bars',
    ).toEqual(
        counts.map((count, bin) => ({
            bin,
            count,
            inside: !count ? 'none' : hasSelected[bin] ? 'red' : unselected,
            above: hasAbove[bin] ? 'none' : 'not read',
        })),
    );
}

/**
 * Checks the point of each source in the Flux against Size scatter. The axes span the Flux and the
 * Size range of `sources`. A selected point is red. The others are blue, at an alpha of 0.7 while
 * there is a selection. Points at the same place add up their alpha. A point in a corner of the
 * plot area is under two axis lines, so the user does not see it: it must not be selected, and it
 * is not read.
 */
async function expectScatterPoints(
    page: Page,
    sources: typeof linked,
    selected: string[],
) {
    const range = (values: number[]) => [
        Math.min(...values),
        Math.max(...values),
    ];
    const fluxRange = range(sources.map((source) => source.flux));
    const sizeRange = range(sources.map((source) => source.size));
    const corners = sources.filter(
        (source) =>
            fluxRange.includes(source.flux) && sizeRange.includes(source.size),
    );
    expect(
        corners.filter((source) => selected.includes(source.name)),
        'no selected source is in a corner of the plot',
    ).toEqual([]);
    sources = sources.filter((source) => !corners.includes(source));
    const pixels = await plotPixels(
        page,
        'scatter',
        sources.map((source) => ({ x: source.flux, y: source.size })),
        fluxRange,
        sizeRange,
    );
    const alpha = selected.length ? 0.7 : 1;
    const expected = sources.map((source, i) => {
        if (selected.includes(source.name)) return 'red';
        if (pixels[i].edge) return 'blue/edge';
        // Points at the same place are never on an edge here.
        const same = sources.filter(
            (other) => other.flux === source.flux && other.size === source.size,
        ).length;
        return `blue/${Math.round((1 - (1 - alpha) ** same) * 10) / 10}`;
    });
    expect(
        sources.map((source, i) => [source.name, plotColor(pixels[i])]),
        'the scatter points',
    ).toEqual(sources.map((source, i) => [source.name, expected[i]]));
}

/** The right edge of the rightmost histogram bar, in CSS pixels from the top left of the canvas. */
async function topBar(page: Page) {
    return plot(page, 'histogram')
        .locator('canvas')
        .first()
        .evaluate((canvas: HTMLCanvasElement, rgb) => {
            const { width, height } = canvas;
            const data = canvas
                .getContext('2d')!
                .getImageData(0, 0, width, height).data;
            for (let x = width - 1; x >= 0; x--)
                for (let y = height - 1; y >= 0; y--) {
                    const i = (y * width + x) * 4;
                    if (
                        data[i] === rgb[0] &&
                        data[i + 1] === rgb[1] &&
                        data[i + 2] === rgb[2]
                    ) {
                        const bounds = canvas.getBoundingClientRect();
                        return {
                            x: ((x - 3) * bounds.width) / width,
                            y: ((y - 3) * bounds.height) / height,
                        };
                    }
                }
            throw new Error('No histogram bar was drawn');
        }, BAR_RGB);
}

/** The tabs of the docked stack that holds `title`: their titles and which one is in front. */
async function stackTabs(page: Page, title: string) {
    return page.evaluate((title) => {
        const tab = [
            ...document.querySelectorAll('.flexlayout__tab_button'),
        ].find((element) => element.textContent?.includes(title));
        const header = tab?.closest('.flexlayout__tabset');
        return header
            ? [...header.querySelectorAll('.flexlayout__tab_button')].map(
                  (element) => ({
                      title: element.textContent?.trim(),
                      active: element.classList.contains(
                          'flexlayout__tab_button--selected',
                      ),
                  }),
              )
            : [];
    }, title);
}

/** Docks a floating widget, found by its header title, in the tab set of the docked tab named `tab`: the user drags the pin of the widget onto the set. */
async function dock(title: Locator, tab: string) {
    const pin = title
        .page()
        .getByTestId(
            (await title.getAttribute('data-testid'))!.replace(
                /-title$/,
                '-dock-button',
            ),
        );
    // A drop on the middle of a tab set adds the widget as a tab of the set.
    const tabset = title
        .page()
        .locator('.flexlayout__tabset')
        .filter({
            has: title
                .page()
                .locator('.flexlayout__tab_button', { hasText: tab }),
        });
    const box = (await tabset.boundingBox())!;
    await pin.hover();
    await title.page().mouse.down();
    await title
        .page()
        .mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
            steps: 20,
        });
    await title
        .page()
        .mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2 + 5, {
            steps: 5,
        });
    await title.page().mouse.up();
}

/** Builds the linked catalog scene of W1 and returns after the top Flux bin is selected. */
async function buildLinkedScene(page: Page) {
    await start(page);
    // A second catalog on the same image, so that a selection bound to the wrong catalog shows.
    await importCatalog(page, OTHER, 5);
    await importCatalog(page, LINKED, 40, workspacesDirectory);
    const table = catalog(page);
    await table
        .getByTestId('filterable-table-filter-input-4')
        .first()
        .fill('>=2');
    await table.getByTestId('catalog-filter-button').click();
    await expect(
        table.getByTestId('catalog-table-filtering-info'),
    ).toContainText('36 filtered entries');
    await expect(table.getByTestId('catalog-filter-button')).toHaveAttribute(
        'aria-disabled',
        'true',
    );
    // Sort by Mag, descending: the selected sources then come last.
    const magHeader = table
        .getByTestId('filterable-table-header-5')
        .last()
        .locator('.sort-icon');
    await magHeader.click();
    await magHeader.click();
    await expect
        .poll(async () => (await linkedState(page)).sorting)
        .toEqual(['Mag', 1]);
    await catalog(page).getByTestId('catalog-plot-button').click();
    await expect
        .poll(() => overlayColorAt(page, [kept[0]], SOURCE_RGB))
        .not.toEqual([0]);

    // A 2D scatter of Flux against Size, docked in front of the X profile.
    await choose(
        page,
        table.getByTestId('catalog-rendering-type-dropdown'),
        '2D scatter',
    );
    await choose(
        page,
        table.getByTestId('catalog-rendering-column-x-dropdown'),
        'Flux',
    );
    await choose(
        page,
        table.getByTestId('catalog-rendering-column-y-dropdown'),
        'Size',
    );
    await table.getByTestId('catalog-plot-button').click();
    await expect(plot(page, 'scatter').locator('canvas').first()).toBeVisible();
    await dock(plotTitle(page, '2D scatter'), 'X Profile');
    await expect
        .poll(() => stackTabs(page, 'X Profile'))
        .toEqual([
            { title: 'X Profile: Cursor', active: false },
            {
                title: expect.stringMatching(/^Catalog 2D scatter/),
                active: true,
            },
        ]);
    await choose(
        page,
        plotWidget(page, 'scatter').getByTestId(
            'catalog-plot-widget-stat-dropdown',
        ),
        'Mag',
    );

    // A Flux histogram, floating over the Y profile.
    await choose(
        page,
        table.getByTestId('catalog-rendering-type-dropdown'),
        'Histogram',
    );
    await choose(
        page,
        table.getByTestId('catalog-rendering-column-x-dropdown'),
        'Flux',
    );
    await table.getByTestId('catalog-plot-button').click();
    await expect(
        plot(page, 'histogram').locator('canvas').first(),
    ).toBeVisible();

    // Dock the table at the bottom right, in front of the Image List, the Animator and the Region List.
    await dock(
        page
            .locator(
                '[data-testid^="catalog-overlay-component-"][data-testid$="-header-title"]',
            )
            .first(),
        'Image List',
    );
    await expect
        .poll(() => stackTabs(page, 'Image List'))
        .toEqual([
            { title: 'Image List', active: false },
            { title: 'Animator', active: false },
            { title: 'Region List', active: false },
            { title: expect.stringMatching(/^Catalog/), active: true },
        ]);

    // Select the top Flux bin from the histogram.
    await expect
        .poll(() => plotColorCount(page, 'histogram', BAR_RGB))
        .toBeGreaterThan(0);
    await plot(page, 'histogram')
        .locator('canvas')
        .first()
        .click({ position: await topBar(page) });
    await expect
        .poll(async () => (await linkedState(page)).selectedNames)
        .toEqual(topBinNames);
    // Move the mouse off the bar, so that the bar is not drawn hovered.
    await page.mouse.move(0, 0);
}

/** The checks that hold while the top bin is selected, both before the save and after the restore. */
async function expectLinkedSelection(page: Page) {
    const catalogs = await readApp(page, readLinked);
    expect(catalogs.map((c: any) => [c.file, c.selectedNames])).toEqual([
        [OTHER, []],
        [LINKED, topBinNames],
    ]);
    const state = catalogs.find((c: any) => c.file === LINKED);
    expect(state).toMatchObject({
        file: LINKED,
        selectedNames: topBinNames,
        showingSelectedOnly: false,
        hasOverlay: true,
        sorting: ['Mag', 1],
        rows: kept.length,
    });
    // The table shows the selected rows, highlighted, inside its viewport, without a scroll by the test.
    await expect
        .poll(async () =>
            (await tableRows(catalog(page)))
                .filter((row) => row.selected)
                .map((row) => row.name)
                .sort(),
        )
        .toEqual(topBinNames);
    await expect(
        catalog(page).getByTestId('catalog-table-filtering-info'),
    ).toContainText('36 filtered entries');
    await expect(
        catalog(page).getByTestId('catalog-filter-button'),
    ).toHaveAttribute('aria-disabled', 'true');
    // The overlay draws the selected sources in the selection color and the others in the source color.
    await expect
        .poll(async () =>
            (await overlayColorAt(page, topBin, SELECTED_RGB)).map(
                (count) => count > 0,
            ),
        )
        .toEqual(topBin.map(() => true));
    // A selection from a plot moves the view to the selected sources. Check the other sources that the view shows.
    const view = await readApp(page, (app: any) => ({
        ...app.activeFrame.requiredFrameView,
    }));
    const others = kept.filter(
        (source) =>
            !topBinNames.includes(source.name) &&
            source.x > view.xMin + 0.5 &&
            source.x < view.xMax - 0.5 &&
            source.y > view.yMin + 0.5 &&
            source.y < view.yMax - 0.5,
    );
    expect(
        others.length,
        'the view shows sources that are not selected',
    ).toBeGreaterThan(0);
    expect(
        (await overlayColorAt(page, others, SOURCE_RGB)).every(
            (count) => count > 0,
        ),
    ).toBe(true);
    expect(
        (await overlayColorAt(page, others, SELECTED_RGB)).every(
            (count) => count === 0,
        ),
    ).toBe(true);
    // The scatter shows the Mag statistic of the selection, and draws the selection.
    await expect(
        plotWidget(page, 'scatter').getByTestId('catalog-plot-info'),
    ).toContainText(magStatistic(topBin));
    await expect(() => expectScatterPoints(page, kept, topBinNames)).toPass({
        timeout: 10_000,
    });
    // The scatter is in front of the X profile, which keeps its own tab behind it.
    expect(await stackTabs(page, 'X Profile')).toEqual([
        { title: 'X Profile: Cursor', active: false },
        { title: expect.stringMatching(/^Catalog 2D scatter/), active: true },
    ]);
}

test.describe('Workspace Catalog Flow', () => {
    test.setTimeout(150_000);
    const flow = useFlowPage();

    for (const path of FLOW_PATHS) {
        test(`W1 ${path} | Linked catalog selection survives closing a plot`, async ({
            page,
        }, info) => {
            const recorder = new FlowRecorder(page, info, path);
            await buildLinkedScene(page);
            await expectLinkedSelection(page);
            await expectHistogramBars(page, kept, topBinNames);
            const crops = () => [
                { name: 'viewer', locator: page.getByTestId('viewer-div') },
                { name: 'table', locator: catalog(page) },
                { name: 'scatter', locator: plot(page, 'scatter') },
                { name: 'histogram', locator: plot(page, 'histogram') },
            ];
            const plotsBefore = await readApp(page, readPlots);
            await recorder.stage(
                'before-save',
                {
                    linked: await readApp(page, readLinked),
                    plots: plotsBefore,
                },
                crops(),
            );
            expect(plotsBefore).toMatchObject(PLOTS);
            expect(plotsBefore).toHaveLength(PLOTS.length);

            if (path === 'restore') {
                const workspace = await saveThroughUi(
                    page,
                    flow.database,
                    'w1',
                );
                expect(workspace.catalogs).toHaveLength(2);
                const saved = workspace.catalogs.find(
                    (c: any) => c.source.filename === LINKED,
                );
                expect(
                    workspace.catalogs.find(
                        (c: any) => c.source.filename === OTHER,
                    ).selection?.rowRanges ?? [],
                ).toEqual([]);
                expect(saved.selection.rowRanges.length).toBeGreaterThan(0);
                expect(saved.tableConfig.sorting).toMatchObject({
                    columnName: 'Mag',
                });
                const { atEnd } = await openUntouched(
                    page,
                    'w1',
                    (app: any) => ({
                        catalogs: [
                            ...app.catalogStore.catalogProfileStores.values(),
                        ].map((profile: any) => ({
                            file: profile.catalogInfo.fileInfo.name,
                            selected: profile.selectedPointIndices.length,
                        })),
                        plots: ((app: any) => {
                            // The catalog of each plot, by the file name: the runtime IDs differ between sessions.
                            const files = new Map<string, string | null>();
                            for (const state of app.catalogStore.widgetBindings.plots.values())
                                for (const [
                                    fileId,
                                    widgetId,
                                ] of state.plotWidgetIds)
                                    files.set(
                                        widgetId,
                                        app.catalogStore.catalogProfileStores.get(
                                            fileId,
                                        )?.catalogInfo.fileInfo.name ?? null,
                                    );
                            return [
                                ...app.widgetsStore.catalogPlotWidgets.entries(),
                            ]
                                .map(([widgetId, widget]: any) => ({
                                    file: files.get(widgetId) ?? null,
                                    plotType: widget.plotType,
                                    x: widget.xColumnName,
                                    y: widget.yColumnName ?? null,
                                    statistic: widget.statisticColumnName,
                                    statisticText: widget.statisticString,
                                }))
                                .sort((a: any, b: any) =>
                                    a.plotType.localeCompare(b.plotType),
                                );
                        })(app).map(({ statisticText, ...plot }: any) => plot),
                    }),
                );
                await recorder.stage('restore-end', atEnd);
                // The restore ends with the catalog, its selection and both plots.
                expect(atEnd).toEqual({
                    catalogs: [
                        { file: OTHER, selected: 0 },
                        { file: LINKED, selected: topBin.length },
                    ],
                    plots: PLOTS,
                });
                // The checks below only read the app, and wait for the rows and the overlay to arrive.
                await expectLinkedSelection(page);
                await expect(() =>
                    expectHistogramBars(page, kept, topBinNames),
                ).toPass({ timeout: 10_000 });
            }
            const plotsObserved = await readApp(page, readPlots);
            await recorder.stage(
                'first-observation',
                {
                    linked: await readApp(page, readLinked),
                    plots: plotsObserved,
                },
                crops(),
                ['scatter', 'histogram'],
            );
            expect(plotsObserved).toEqual(plotsBefore);

            // First action: close the histogram. The scatter and the table keep the selection.
            await page
                .getByTestId(
                    (await plotTitle(page, 'Histogram').getAttribute(
                        'data-testid',
                    ))!.replace(/-title$/, '-close-button'),
                )
                .click();
            await expect(plot(page, 'histogram')).toHaveCount(0);
            await page.mouse.move(0, 0);
            await expectLinkedSelection(page);
            expect(
                (await readApp(page, readPlots)).map((p: any) => p.plotType),
            ).toEqual(['2D scatter']);
            await recorder.stage(
                'after-close',
                {
                    linked: await readApp(page, readLinked),
                    plots: await readApp(page, readPlots),
                },
                crops(),
            );

            // Reset the filter: the table, the overlay and the scatter lose the selection and the overlay goes.
            await catalog(page).getByTestId('catalog-reset-button').click();
            await expect(
                catalog(page).getByTestId('catalog-table-filtering-info'),
            ).toContainText('total 40 entries');
            await expect
                .poll(async () => await linkedState(page))
                .toMatchObject({
                    selectedNames: [],
                    hasOverlay: false,
                    rows: 40,
                });
            await expect
                .poll(() =>
                    overlayColorAt(page, [...topBin, kept[0]], SOURCE_RGB),
                )
                .toEqual([0, 0, 0]);
            expect(await overlayColorAt(page, topBin, SELECTED_RGB)).toEqual([
                0, 0,
            ]);
            // The scatter keeps every source, now all 40, and none is selected.
            await expect(() => expectScatterPoints(page, linked, [])).toPass({
                timeout: 10_000,
            });
            expect(
                (await tableRows(catalog(page))).filter((row) => row.selected),
            ).toEqual([]);
            await recorder.stage(
                'after-reset',
                {
                    linked: await readApp(page, readLinked),
                    plots: await readApp(page, readPlots),
                },
                crops(),
            );
        });
    }

    // Side checks of W1, kept apart so that their focus changes do not touch the main flow.
    test('W1 side | Catalog help, the focus of one floating widget, and the Apply filter button', async ({
        page,
    }) => {
        await start(page);
        await importCatalog(page, LINKED, 40, workspacesDirectory);
        const table = catalog(page);
        // Help opens the drawer with the catalog widget page, and Escape closes it.
        const tableTitle = page
            .locator(
                '[data-testid^="catalog-overlay-component-"][data-testid$="-header-title"]',
            )
            .first();
        const tableId = (await tableTitle.getAttribute('data-testid'))!.replace(
            /-header-title$/,
            '',
        );
        await page.getByTestId(`${tableId}-header-help-button`).click();
        const drawer = page.locator('.help-drawer');
        await expect(drawer).toBeVisible();
        await expect(drawer.locator('iframe')).toHaveAttribute(
            'title',
            /CATALOG/i,
        );
        await expect(drawer.locator('iframe')).toHaveAttribute(
            'src',
            /catalog/i,
        );
        await page.keyboard.press('Escape');
        await expect(drawer).toBeHidden();

        // With a histogram floating over the table, a click on the table brings only the table to the front.
        await choose(
            page,
            table.getByTestId('catalog-rendering-type-dropdown'),
            'Histogram',
        );
        await choose(
            page,
            table.getByTestId('catalog-rendering-column-x-dropdown'),
            'Flux',
        );
        await table.getByTestId('catalog-plot-button').click();
        await expect(
            plot(page, 'histogram').locator('canvas').first(),
        ).toBeVisible();
        const zIndex = (title: Locator) =>
            title.evaluate((element) =>
                Number(
                    getComputedStyle(
                        element.closest('[data-testid][style*="z-index"]') ??
                            element.closest('.react-draggable')!,
                    ).zIndex,
                ),
            );
        const histogramTitle = plotTitle(page, 'Histogram');
        expect(await zIndex(histogramTitle)).toBeGreaterThan(
            await zIndex(tableTitle),
        );
        await tableTitle.click();
        await expect
            .poll(
                async () =>
                    (await zIndex(tableTitle)) - (await zIndex(histogramTitle)),
            )
            .toBeGreaterThan(0);

        // Editing a filter enables Apply filter. Applying it disables the button again.
        const apply = table.getByTestId('catalog-filter-button');
        await expect(apply).toHaveAttribute('aria-disabled', 'true');
        await table
            .getByTestId('filterable-table-filter-input-4')
            .first()
            .fill('>=2');
        await expect(apply).not.toHaveAttribute('aria-disabled', 'true');
        await apply.click();
        await expect(
            table.getByTestId('catalog-table-filtering-info'),
        ).toContainText('36 filtered entries');
        await expect(apply).toHaveAttribute('aria-disabled', 'true');
        // The histogram follows the filter: ceil(sqrt(36)) = 6 bins over the kept sources.
        await expect
            .poll(async () =>
                (await readApp(page, readPlots)).map((p: any) => p.plotType),
            )
            .toEqual(['Histogram']);
        await expect(
            plotWidget(page, 'histogram').getByTestId(
                'catalog-plot-widget-bin-input',
            ),
        ).toHaveValue('6');
    });

    // kswang's report on #2982: after a restore, the floating histogram and scatter lost their Help
    // buttons. Then, with one floating window left, check that its header still takes the clicks.
    test('W1 side restore | Restored floating histogram and scatter keep their Help buttons', async ({
        page,
    }) => {
        await start(page);
        await importCatalog(page, LINKED, 40, workspacesDirectory);
        const table = catalog(page);
        for (const [type, columns] of [
            ['Histogram', ['Flux']],
            ['2D scatter', ['Flux', 'Size']],
        ] as const) {
            await choose(
                page,
                table.getByTestId('catalog-rendering-type-dropdown'),
                type,
            );
            await choose(
                page,
                table.getByTestId('catalog-rendering-column-x-dropdown'),
                columns[0],
            );
            if (columns[1])
                await choose(
                    page,
                    table.getByTestId('catalog-rendering-column-y-dropdown'),
                    columns[1],
                );
            await table.getByTestId('catalog-plot-button').click();
        }
        // Dock the table, so that the two plots are the only floating windows.
        await dock(
            page
                .locator(
                    '[data-testid^="catalog-overlay-component-"][data-testid$="-header-title"]',
                )
                .first(),
            'Image List',
        );
        await expect
            .poll(() =>
                readApp(
                    page,
                    (app: any) => app.widgetsStore.floatingWidgets.length,
                ),
            )
            .toBe(2);
        await saveThroughUi(page, flow.database, 'w1-help');
        const { atEnd } = await openUntouched(page, 'w1-help', (app: any) =>
            app.widgetsStore.floatingWidgets.map(
                (widget: any) => widget.helpType ?? null,
            ),
        );
        // The two plots come back floating, each with the help page of its plot type.
        expect(atEnd.sort()).toEqual(
            ['Catalog Histogram Plot', 'Catalog Scatter Plot'].sort(),
        );

        const header = async (type: 'Histogram' | '2D scatter') =>
            (await plotTitle(page, type).getAttribute('data-testid'))!.replace(
                /-title$/,
                '',
            );
        const zIndex = (id: string) =>
            page
                .getByTestId(`${id}-title`)
                .evaluate((element) =>
                    Number(
                        getComputedStyle(element.closest('.react-draggable')!)
                            .zIndex,
                    ),
                );
        /**
         * Clicks a window where the user sees it: on its title if a part of it shows, otherwise on
         * a part of the window that shows and is not a control, a plot or a resize handle.
         */
        const clickTitle = async (id: string) => {
            const point = await page
                .getByTestId(`${id}-title`)
                .evaluate((title) => {
                    const window = title.closest('.react-draggable')!;
                    const shows = (x: number, y: number, inside: Element) => {
                        const hit = document.elementFromPoint(x, y);
                        return (
                            !!hit &&
                            inside.contains(hit) &&
                            !hit.closest(
                                'button, a, input, canvas, .bp6-popover-target, [data-testid$="button"], [class*="button"]',
                            ) &&
                            // The resize handles stick out of the window.
                            !getComputedStyle(hit).cursor.includes('resize')
                        );
                    };
                    for (const inside of [title, window]) {
                        const box = inside.getBoundingClientRect();
                        for (let y = box.top + 2; y < box.bottom; y += 4)
                            for (let x = box.left + 2; x < box.right; x += 4)
                                if (shows(x, y, inside)) return { x, y };
                    }
                    return null;
                });
            expect(point, `a part of ${id} shows`).not.toBeNull();
            await page.mouse.click(point!.x, point!.y);
        };
        /** Clicks the Help button where the user sees it, and checks the page that opens. */
        const expectHelp = async (
            id: string,
            title: string,
            anchor: string,
        ) => {
            const help = page.getByTestId(`${id}-help-button`);
            await expect(help).toBeVisible();
            // The button itself is under its center, not another window.
            const box = (await help.boundingBox())!;
            expect(
                await page.evaluate(
                    ({ x, y, id }) =>
                        !!document
                            .elementFromPoint(x, y)
                            ?.closest(`[data-testid="${id}-help-button"]`),
                    {
                        x: box.x + box.width / 2,
                        y: box.y + box.height / 2,
                        id,
                    },
                ),
                `the Help button of ${title} takes the click`,
            ).toBe(true);
            await page.mouse.click(
                box.x + box.width / 2,
                box.y + box.height / 2,
            );
            const drawer = page.locator('.help-drawer');
            await expect(drawer).toBeVisible();
            await expect(drawer.locator('iframe')).toHaveAttribute(
                'title',
                title,
            );
            await expect(drawer.locator('iframe')).toHaveAttribute(
                'src',
                new RegExp(`catalog_widget\\.html#${anchor}$`),
            );
            await page.keyboard.press('Escape');
            await expect(drawer).toBeHidden();
            await page.mouse.move(0, 0);
        };
        const histogram = await header('Histogram');
        const scatter = await header('2D scatter');
        // Two floating windows that overlap: a click on a title brings that window to the front,
        // and then its Help button takes the click.
        for (const [id, other, title, anchor] of [
            [
                histogram,
                scatter,
                'Catalog Histogram Plot',
                'catalog-histogram-plot',
            ],
            [
                scatter,
                histogram,
                'Catalog Scatter Plot',
                'catalog-2d-scatter-plot',
            ],
        ]) {
            await clickTitle(id);
            await expect
                .poll(async () => (await zIndex(id)) - (await zIndex(other)))
                .toBeGreaterThan(0);
            await expectHelp(id, title, anchor);
        }

        // One floating window left: its title takes the focus, and its Help button still works.
        await page.getByTestId(`${histogram}-close-button`).click();
        await expect(plot(page, 'histogram')).toHaveCount(0);
        await clickTitle(scatter);
        await expect(
            page
                .getByTestId(`${scatter}-title`)
                .locator(
                    'xpath=ancestor::*[contains(@class,"floating-header")][1]',
                ),
        ).toHaveClass(/\bselected\b/);
        await expectHelp(
            scatter,
            'Catalog Scatter Plot',
            'catalog-2d-scatter-plot',
        );
    });
});

// W2: catalog column mapping and reset.
const MAPPING = 'workspace-mapping.vot';
// workspace-mapping.vot, as test_data/workspaces/generate.mjs writes it.
const mapped = [
    { name: 'M-A', x: 3, y: 3, major: 1, temp: 30, pa: 2 },
    { name: 'M-B', x: 12, y: 3, major: 3, temp: 10, pa: 0 },
    { name: 'M-C', x: 3, y: 12, major: 2, temp: 40, pa: 16 },
    { name: 'M-D', x: 12, y: 12, major: 4, temp: 20, pa: 1 },
];
const unit = (value: number, values: number[]) =>
    (value - Math.min(...values)) / (Math.max(...values) - Math.min(...values));
/**
 * What CARTA should draw for each source, worked out from the fixture and the documented defaults
 * of a mapping: a linear scale from the smallest to the largest value of the column. A size maps
 * to a diameter from Size min to Size max, which the scene sets to 10 and 40 screen pixels. A color
 * maps to the Viridis color map, and an orientation to 0-720 degrees, counter-clockwise from up. A
 * line segment looks the same after 180 degrees.
 */
const SIZE_RANGE = [10, 40];
const VIRIDIS: [number, number[]][] = [
    [0, [68, 1, 84]],
    [1 / 3, [49, 104, 142]],
    [2 / 3, [53, 183, 121]],
    [1, [253, 231, 37]],
];
const expectedMarks = mapped.map((source) => {
    const size = unit(
        source.major,
        mapped.map((s) => s.major),
    );
    const color = unit(
        source.temp,
        mapped.map((s) => s.temp),
    );
    const angle =
        unit(
            source.pa,
            mapped.map((s) => s.pa),
        ) * 720;
    return {
        name: source.name,
        length: SIZE_RANGE[0] + (SIZE_RANGE[1] - SIZE_RANGE[0]) * size,
        rgb: VIRIDIS.find(([t]) => Math.abs(t - color) < 1e-9)![1],
        axis: angle % 180,
    };
});
/**
 * The pixel tolerances of the marker measurements. The feather and the line ends change a length by
 * up to 3 pixels. The lengths of the scene differ by 10 pixels, so 3.5 keeps them apart. The axis
 * of a line of 10 pixels or more is within 8 degrees.
 */
const LENGTH_TOLERANCE = 3.5;
const AXIS_TOLERANCE = 8;
/** What a mark looks like after Reset filter and Plot: the catalog size, color and no rotation. */
const defaultMark = { length: 10, rgb: SOURCE_RGB, axis: 0 };
// catalog-sky.vot, as test_data/catalogs/generate-e2e.mjs writes it: the sources on the image, at
// their 0-based pixels by the inverse of the SIN projection of catalog-image.fits.
const sky = [
    { name: 'Alpha', ra: 180.004, dec: -30.003 },
    { name: 'Beta', ra: 179.999, dec: -30.0 },
    { name: 'Gamma', ra: 179.995, dec: -29.996 },
    { name: 'Delta', ra: 180.002, dec: -29.994 },
].map(({ name, ra, dec }) => {
    const rad = Math.PI / 180;
    const delta = (ra - 180) * rad;
    const d = dec * rad;
    const d0 = -30 * rad;
    const l = Math.cos(d) * Math.sin(delta);
    const m =
        Math.sin(d) * Math.cos(d0) -
        Math.cos(d) * Math.sin(d0) * Math.cos(delta);
    return { name, x: 7 - l / (0.001 * rad), y: 7 + m / (0.001 * rad) };
});

/**
 * Measures each marker of the mapped catalog on the catalog canvas, in a window around the source:
 * its mean color, the angle of its long axis counter-clockwise from up and modulo 180, and its
 * length along that axis. The image is gray, so only the marker has color.
 */
async function measureMarks(
    page: Page,
    points: { x: number; y: number }[],
    radius = 24,
) {
    return page.evaluate(
        ({ points, radius }) => {
            const view = (window as any).app.activeFrame.requiredFrameView;
            const source = document.querySelector(
                '#catalog-canvas',
            ) as HTMLCanvasElement;
            const canvas = document.createElement('canvas');
            canvas.width = source.width;
            canvas.height = source.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            );
            return points.map(({ x, y }) => {
                const cx = Math.round(
                    ((x - view.xMin) / (view.xMax - view.xMin)) * width,
                );
                const cy = Math.round(
                    (1 - (y - view.yMin) / (view.yMax - view.yMin)) * height,
                );
                const pixels: number[][] = [];
                const rgb = [0, 0, 0];
                let solid = 0;
                for (let py = cy - radius; py <= cy + radius; py++)
                    for (let px = cx - radius; px <= cx + radius; px++) {
                        if (px < 0 || py < 0 || px >= width || py >= height)
                            continue;
                        const i = (py * width + px) * 4;
                        if (data[i + 3] < 128) continue;
                        pixels.push([px, py]);
                        if (data[i + 3] >= 250) {
                            solid++;
                            for (let c = 0; c < 3; c++) rgb[c] += data[i + c];
                        }
                    }
                if (pixels.length < 3)
                    return {
                        count: pixels.length,
                        rgb: null,
                        axis: null,
                        length: 0,
                    };
                const mx = pixels.reduce((a, p) => a + p[0], 0) / pixels.length;
                const my = pixels.reduce((a, p) => a + p[1], 0) / pixels.length;
                let sxx = 0;
                let syy = 0;
                let sxy = 0;
                for (const [px, py] of pixels) {
                    sxx += (px - mx) ** 2;
                    syy += (py - my) ** 2;
                    sxy += (px - mx) * (py - my);
                }
                // The long axis, in screen coordinates with y down.
                const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
                const ux = Math.cos(theta);
                const uy = Math.sin(theta);
                const along = pixels.map(
                    ([px, py]) => (px - mx) * ux + (py - my) * uy,
                );
                const axis =
                    ((((Math.atan2(-ux, -uy) * 180) / Math.PI) % 180) + 180) %
                    180;
                return {
                    count: pixels.length,
                    rgb: solid ? rgb.map((v) => Math.round(v / solid)) : null,
                    axis,
                    length: Math.max(...along) - Math.min(...along) + 1,
                    offset: [mx - cx, my - cy],
                };
            });
        },
        { points, radius },
    );
}
/** The difference of two axes of a line, in degrees, modulo 180. */
const axisDifference = (a: number, b: number) => {
    const d = Math.abs(a - b) % 180;
    return Math.min(d, 180 - d);
};

/**
 * Checks each mark of the mapped catalog against `expected`: drawn, its length, its color, and
 * the axis of its line. The lengths must also come in the order of the expected lengths.
 */
async function expectMappedMarks(
    page: Page,
    expected: {
        name: string;
        length: number;
        rgb: number[];
        axis: number;
    }[] = expectedMarks,
) {
    const marks = await measureMarks(page, mapped);
    const report = JSON.stringify({ marks, expected });
    for (const [index, mark] of marks.entries()) {
        const want = expected[index];
        expect(mark.count, `${want.name} is drawn: ${report}`).toBeGreaterThan(
            5,
        );
        expect(
            Math.abs(mark.length - want.length),
            `${want.name} length: ${report}`,
        ).toBeLessThanOrEqual(LENGTH_TOLERANCE);
        expect(
            Math.max(...want.rgb.map((c, k) => Math.abs(mark.rgb![k] - c))),
            `${want.name} color: ${report}`,
        ).toBeLessThanOrEqual(COLOR_TOLERANCE);
        expect(
            axisDifference(mark.axis!, want.axis),
            `${want.name} axis: ${report}`,
        ).toBeLessThanOrEqual(AXIS_TOLERANCE);
    }
    const order = (lengths: number[]) =>
        lengths.map((_, k) => k).sort((a, b) => lengths[a] - lengths[b]);
    if (new Set(expected.map((mark) => mark.length)).size === expected.length)
        expect(
            order(marks.map((mark) => mark.length)),
            `the order of the lengths: ${report}`,
        ).toEqual(order(expected.map((mark) => mark.length)));
    return marks;
}

/**
 * Checks that the other catalog still draws a mark at each of its sources on the image, in the
 * source color: a ring of at least 8 pixels.
 */
async function expectSkyMarks(page: Page) {
    const counts = await overlayColorAt(page, sky, SOURCE_RGB);
    expect(
        sky.map((source, k) => [source.name, counts[k] >= 8]),
        `the marks of ${OTHER}: ${JSON.stringify(counts)}`,
    ).toEqual(sky.map((source) => [source.name, true]));
}

function readMappings(app: any) {
    const store = app.catalogStore;
    return [...store.catalogProfileStores.entries()].map(
        ([id, profile]: any) => {
            const display = store.getCatalogDisplayStore(id);
            return {
                file: profile.catalogInfo.fileInfo.name,
                shape: display.catalogShape,
                size: display.sizeMapColumn,
                sizeRange: [display.sizeMin.diameter, display.sizeMax.diameter],
                color: display.colorMapColumn,
                colorMap: display.colorMap,
                orientation: display.orientationMapColumn,
                hasOverlay: display.hasPlottedImageOverlay,
            };
        },
    );
}

async function setGrayImage(page: Page) {
    const renderConfig = page.getByTestId('render-config-0-content');
    await renderConfig.getByTestId('colormap-dropdown').click();
    await page.getByRole('menuitem', { name: 'gray', exact: true }).click();
    await expect
        .poll(() =>
            readApp(page, (app: any) => app.activeFrame.renderConfig.colorMap),
        )
        .toBe('gray');
}

/** Opens the catalog settings on `tab` and chooses `column` for it. */
async function mapColumn(
    page: Page,
    tab: 'size' | 'color' | 'orientation',
    column: string,
) {
    if (tab !== 'size')
        await page.getByTestId(`catalog-settings-${tab}-tab-title`).click();
    const dropdown =
        tab === 'size'
            ? 'catalog-settings-major-size-column-dropdown'
            : `catalog-settings-${tab}-column-dropdown`;
    await choose(page, page.getByTestId(dropdown), column);
}

async function buildMappingScene(page: Page) {
    await start(page);
    await setGrayImage(page);
    // A second catalog with a size mapping of its own. Reset must leave it alone.
    await importCatalog(page, OTHER, 5);
    await catalog(page).getByTestId('catalog-plot-button').click();
    await catalog(page).getByTestId('catalog-size-button').click();
    await mapColumn(page, 'size', 'Size');
    await closeCatalogSettings(page);
    await importCatalog(page, MAPPING, 4, workspacesDirectory);
    await catalog(page).getByTestId('catalog-plot-button').click();
    await catalog(page).getByTestId('catalog-size-button').click();
    await page.getByTestId('catalog-settings-shape-dropdown').click();
    await page.getByTestId('catalog-settings-shape-linesegment-filled').click();
    await mapColumn(page, 'size', 'Major');
    // Longer lines than the default 5-20 pixels, so that the axis of each line can be measured.
    for (const [placeholder, value] of [
        ['Min', SIZE_RANGE[0]],
        ['Max', SIZE_RANGE[1]],
    ] as const) {
        const input = page
            .locator('.catalog-settings')
            .getByPlaceholder(placeholder, { exact: true })
            .first();
        await input.fill(String(value));
        await input.press('Enter');
    }
    await mapColumn(page, 'color', 'Temp');
    await mapColumn(page, 'orientation', 'PA');
    await closeCatalogSettings(page);
    // Dock the table, so that it does not cover the marks in the viewer.
    await dock(
        page
            .locator(
                '[data-testid^="catalog-overlay-component-"][data-testid$="-header-title"]',
            )
            .first(),
        'Image List',
    );
    await expect
        .poll(() =>
            readApp(
                page,
                (app: any) => app.widgetsStore.floatingWidgets.length,
            ),
        )
        .toBe(0);
    await page.mouse.move(0, 0);
}

const mappingState = [
    {
        file: OTHER,
        size: 'Size',
        color: 'None',
        orientation: 'None',
        hasOverlay: true,
    },
    {
        file: MAPPING,
        shape: 20,
        size: 'Major',
        sizeRange: SIZE_RANGE,
        color: 'Temp',
        orientation: 'PA',
        hasOverlay: true,
    },
];

/**
 * Matplotlib's Jet at `t`, as CARTA's color map table holds it: 256 entries, each channel cut to
 * a whole number.
 */
function jet(t: number) {
    const segments = [
        [
            [0, 0],
            [0.35, 0],
            [0.66, 1],
            [0.89, 1],
            [1, 0.5],
        ],
        [
            [0, 0],
            [0.125, 0],
            [0.375, 1],
            [0.64, 1],
            [0.91, 0],
            [1, 0],
        ],
        [
            [0, 0.5],
            [0.11, 1],
            [0.34, 1],
            [0.65, 0],
            [1, 0],
        ],
    ];
    const x = Math.round(t * 255) / 255;
    return segments.map((points) => {
        const k = points.findIndex(([at]) => at >= x);
        const [x1, y1] = points[k];
        const [x0, y0] = points[Math.max(0, k - 1)];
        const y = x1 === x0 ? y1 : y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
        return Math.floor(y * 255);
    });
}
/** The color of each mapped source under each known color map, from its Temp value. */
const PALETTES: Record<string, number[][]> = {
    viridis: expectedMarks.map((mark) => mark.rgb),
    jet: mapped.map((source) =>
        jet(
            unit(
                source.temp,
                mapped.map((s) => s.temp),
            ),
        ),
    ),
};

/**
 * Plots the mapped catalog, presses Reset filter, plots it again and maps Temp to color. Checks
 * that the color mapping is bound to Temp, that each source is drawn, and that all four colors come
 * from one known color map, which the store names too. Returns the name of that color map.
 */
async function colorMappingAfterReset(page: Page) {
    await start(page);
    await setGrayImage(page);
    await importCatalog(page, MAPPING, 4, workspacesDirectory);
    await catalog(page).getByTestId('catalog-plot-button').click();
    await catalog(page).getByTestId('catalog-reset-button').click();
    await expect
        .poll(async () => (await readApp(page, readMappings))[0].hasOverlay)
        .toBe(false);
    await catalog(page).getByTestId('catalog-plot-button').click();
    await catalog(page).getByTestId('catalog-color-button').click();
    await choose(
        page,
        page.getByTestId('catalog-settings-color-column-dropdown'),
        'Temp',
    );
    await closeCatalogSettings(page);
    await page.mouse.move(0, 0);
    await expect
        .poll(async () => (await readApp(page, readMappings))[0])
        .toMatchObject({ color: 'Temp', hasOverlay: true });
    await expect
        .poll(async () =>
            (await measureMarks(page, mapped)).map((m) => m.count > 5),
        )
        .toEqual([true, true, true, true]);
    const marks = await measureMarks(page, mapped);
    const matches = Object.entries(PALETTES)
        .filter(([, colors]) =>
            colors.every(
                (rgb, k) =>
                    Math.max(
                        ...rgb.map((c, n) => Math.abs(marks[k].rgb![n] - c)),
                    ) <= COLOR_TOLERANCE,
            ),
        )
        .map(([name]) => name);
    expect(
        matches,
        `the colors come from one known color map: ${JSON.stringify({ marks, PALETTES })}`,
    ).toHaveLength(1);
    expect((await readApp(page, readMappings))[0].colorMap).toBe(matches[0]);
    return matches[0];
}

test.describe('Workspace Catalog Mapping Flow', () => {
    test.setTimeout(150_000);
    const flow = useFlowPage();

    for (const path of FLOW_PATHS) {
        test(`W2 ${path} | Size, color and orientation mappings draw from their own columns and reset`, async ({
            page,
        }, info) => {
            const recorder = new FlowRecorder(page, info, path);
            await buildMappingScene(page);
            expect(await readApp(page, readMappings)).toMatchObject(
                mappingState,
            );
            const crops = () => [
                { name: 'viewer', locator: page.getByTestId('viewer-div') },
            ];
            await expect
                .poll(async () =>
                    (await measureMarks(page, mapped)).map((m) => m.count > 5),
                )
                .toEqual([true, true, true, true]);
            const before = await expectMappedMarks(page);
            await expectSkyMarks(page);
            await recorder.stage(
                'before-save',
                { mappings: await readApp(page, readMappings), marks: before },
                crops(),
            );

            if (path === 'restore') {
                const workspace = await saveThroughUi(
                    page,
                    flow.database,
                    'w2',
                );
                const saved = workspace.catalogs.find(
                    (c: any) => c.source.filename === MAPPING,
                );
                expect(saved.displayConfig).toMatchObject({
                    sizeAxis: { mapColumn: 'Major' },
                    colorAxis: { mapColumn: 'Temp' },
                    orientationAxis: { mapColumn: 'PA' },
                });
                const { atEnd } = await openUntouched(page, 'w2', (app: any) =>
                    [...app.catalogStore.catalogProfileStores.entries()].map(
                        ([id, profile]: any) => {
                            const display =
                                app.catalogStore.getCatalogDisplayStore(id);
                            return [
                                profile.catalogInfo.fileInfo.name,
                                display.sizeMapColumn,
                                display.colorMapColumn,
                                display.orientationMapColumn,
                            ];
                        },
                    ),
                );
                await recorder.stage('restore-end', atEnd);
                expect(atEnd).toEqual([
                    [OTHER, 'Size', 'None', 'None'],
                    [MAPPING, 'Major', 'Temp', 'PA'],
                ]);
                expect(await readApp(page, readMappings)).toMatchObject(
                    mappingState,
                );
                // Wait, without touching the app, for the rows and the overlay to be drawn.
                await expect
                    .poll(
                        async () =>
                            (await measureMarks(page, mapped)).map(
                                (m) => m.count > 5,
                            ),
                        { timeout: 15_000 },
                    )
                    .toEqual([true, true, true, true]);
                await expectMappedMarks(page);
                await expectSkyMarks(page);
            }
            await recorder.stage(
                'first-observation',
                {
                    mappings: await readApp(page, readMappings),
                    marks: await measureMarks(page, mapped),
                },
                crops(),
                ['viewer'],
            );

            // First action: Reset filter on the mapped catalog.
            await catalog(page).getByTestId('catalog-reset-button').click();
            // Wait until the canvas is drawn without the mapped marks. Then read the state once, so
            // that a change in a later task than the reset is seen too.
            await expect
                .poll(async () =>
                    (await measureMarks(page, mapped)).map((m) => m.count),
                )
                .toEqual([0, 0, 0, 0]);
            const afterReset = await readApp(page, readMappings);
            await recorder.stage(
                'after-reset',
                { mappings: afterReset },
                crops(),
            );
            expect(afterReset).toMatchObject([
                mappingState[0],
                {
                    file: MAPPING,
                    size: 'None',
                    sizeRange: [5, 20],
                    color: 'None',
                    orientation: 'None',
                    hasOverlay: false,
                },
            ]);
            // The other catalog keeps its marks.
            await expectSkyMarks(page);

            // Plot again: every source is drawn again, with one color and one size.
            await catalog(page).getByTestId('catalog-plot-button').click();
            await page.mouse.move(0, 0);
            await expect
                .poll(async () =>
                    (await measureMarks(page, mapped)).map((m) => m.count > 5),
                )
                .toEqual([true, true, true, true]);
            const replotted = await expectMappedMarks(
                page,
                mapped.map(({ name }) => ({ name, ...defaultMark })),
            );
            await expectSkyMarks(page);
            await recorder.stage(
                'after-replot',
                {
                    mappings: await readApp(page, readMappings),
                    marks: replotted,
                },
                crops(),
                ['viewer'],
            );
        });
    }

    // CARTA defect: CatalogDisplayStore.ts:650 (resetMaps) sets the color map to Jet, but a new
    // catalog starts with Viridis (CatalogDisplayStore.ts:343). The same lines are on dev. The first
    // test checks what works, and that the colors come from a known color map. The second test fails
    // only on the color map. Remove its test.fail when Reset filter restores the default color map.
    test('W2 side | After Reset filter, a new color mapping draws each source from a known color map', async ({
        page,
    }) => {
        const palette = await colorMappingAfterReset(page);
        expect(['jet', 'viridis']).toContain(palette);
    });

    test('W2 side | After Reset filter, a new color mapping uses the default Viridis color map', async ({
        page,
    }) => {
        // The setup and the color map check run first. Any failure there, such as a mark that is not
        // drawn or a color map that is neither Jet nor Viridis, is an unexpected failure.
        const palette = await colorMappingAfterReset(page);
        test.fail();
        expect(palette).toBe('viridis');
    });
});

// W6b: the W1 scene saved to the worker's real backend and read back from it. Nothing answers or
// changes a /database/workspace request: the test only watches them, and reads the file that the
// backend wrote. The W1 tests above keep the proxy, which the fault checks need.

/** The catalogs and plots when the restore ends. It only reads the stores. */
function readRestoreEnd(app: any) {
    // The catalog of each plot, by the file name: the runtime IDs differ between sessions.
    const files = new Map<string, string | null>();
    for (const state of app.catalogStore.widgetBindings.plots.values())
        for (const [fileId, widgetId] of state.plotWidgetIds)
            files.set(
                widgetId,
                app.catalogStore.catalogProfileStores.get(fileId)?.catalogInfo
                    .fileInfo.name ?? null,
            );
    return {
        frames: app.frames.map((frame: any) => frame.filename),
        catalogs: [...app.catalogStore.catalogProfileStores.values()].map(
            (profile: any) => ({
                file: profile.catalogInfo.fileInfo.name,
                selected: profile.selectedPointIndices.length,
            }),
        ),
        plots: [...app.widgetsStore.catalogPlotWidgets.entries()]
            .map(([widgetId, widget]: any) => ({
                file: files.get(widgetId) ?? null,
                plotType: widget.plotType,
                x: widget.xColumnName,
                y: widget.yColumnName ?? null,
                statistic: widget.statisticColumnName,
            }))
            .sort((a: any, b: any) => a.plotType.localeCompare(b.plotType)),
    };
}

/**
 * The names of the rows in `rowRanges` of a saved catalog selection. The ranges count the rows of
 * the table as the saved filter and sorting show them, from 0, and include both ends. Here the
 * filter keeps Size >= 2 and the sorting is Mag, descending, which the fixture values give.
 */
function namesOfRowRanges(rowRanges: [number, number][]) {
    const shown = [...kept].sort((a, b) => b.mag - a.mag);
    return rowRanges
        .flatMap(([first, last]) =>
            Array.from({ length: last - first + 1 }, (_, i) => first + i),
        )
        .map((row) => shown[row]?.name)
        .sort();
}

/**
 * The fields of a saved W6b workspace that the test checks, read by the catalog file names, not
 * by IDs or places. Each catalog's image ID is read back to its file in the workspace itself.
 */
function summarizeCatalogs(workspace: any) {
    const imageOf = (id: number) =>
        workspace?.files?.find((file: any) => file.id === id)?.source?.filename;
    const catalogOf = (file: string) =>
        workspace?.catalogs?.find((c: any) => c.source?.filename === file);
    const linked = catalogOf(LINKED);
    const other = catalogOf(OTHER);
    return {
        version: workspace?.workspaceVersion,
        catalogs: workspace?.catalogs?.map((c: any) => c.source?.filename),
        linked: {
            image: imageOf(linked?.associatedImageId),
            sizeFilter: linked?.tableConfig?.columnSettings?.Size?.filter,
            sorting: linked?.tableConfig?.sorting && {
                columnName: linked.tableConfig.sorting.columnName,
                sortingType: linked.tableConfig.sorting.sortingType,
            },
            rowRanges: linked?.selection?.rowRanges,
            selectedNames: namesOfRowRanges(linked?.selection?.rowRanges ?? []),
        },
        // An empty selection may be left out.
        other: {
            image: imageOf(other?.associatedImageId),
            rowRanges: other?.selection?.rowRanges ?? [],
        },
    };
}

test.describe('Workspace Catalog Flow saved to the backend', () => {
    test.setTimeout(150_000);
    const saved = new SavedNames();
    test.beforeAll(async ({ cartaBackend }) => {
        await expectBackendStoresUserData(cartaBackend.url);
    });
    test.beforeEach(async ({ page }) => {
        // buildLinkedScene opens the page itself.
        await new PreferenceStore().install(page);
        page.setDefaultTimeout(10_000);
    });
    test.afterEach(async ({ cartaBackend }, info) => {
        // Delete the workspace of the test also when it failed, and keep its own failure.
        const failures = await saved.deleteAll(cartaBackend);
        if (failures.length)
            await info.attach('cleanup-failures', {
                body: failures.join('\n'),
                contentType: 'text/plain',
            });
        expect(failures, 'the workspace of the test is deleted').toEqual([]);
    });

    test('W6b | Linked catalog selection saved to the backend survives closing a plot', async ({
        page,
        cartaBackend,
    }, info) => {
        const recorder = new FlowRecorder(page, info, 'restore');
        await buildLinkedScene(page);
        await expectLinkedSelection(page);
        await expectHistogramBars(page, kept, topBinNames);
        const crops = () => [
            { name: 'viewer', locator: page.getByTestId('viewer-div') },
            { name: 'table', locator: catalog(page) },
            { name: 'scatter', locator: plot(page, 'scatter') },
            { name: 'histogram', locator: plot(page, 'histogram') },
        ];
        const plotsBefore = await readApp(page, readPlots);
        await recorder.stage(
            'before-save',
            { linked: await readApp(page, readLinked), plots: plotsBefore },
            crops(),
        );
        expect(plotsBefore).toMatchObject(PLOTS);
        expect(plotsBefore).toHaveLength(PLOTS.length);

        const name = saved.newName();
        const { workspace, put } = await saveToBackend(
            page,
            name,
            cartaBackend.home,
        );
        const onDisk = summarizeCatalogs(workspace);
        await recorder.stage('saved', { put, onDisk });
        expect(onDisk).toEqual({
            version: 2,
            catalogs: [OTHER, LINKED],
            linked: {
                image: 'catalog-image.fits',
                sizeFilter: '>=2',
                sorting: { columnName: 'Mag', sortingType: 1 },
                rowRanges: [[34, 35]],
                selectedNames: topBinNames,
            },
            // An empty selection may be left out.
            other: { image: 'catalog-image.fits', rowRanges: [] },
        });

        // A new session in the same page and backend, with another image open first, so that the
        // restore replaces a session that is not the saved one.
        await newSession(page);
        await load(page, 'cube.fits');
        expect(await readApp(page, readRestoreEnd)).toEqual({
            frames: ['cube.fits'],
            catalogs: [],
            plots: [],
        });
        const { atEnd, requests } = await openFromBackend(
            page,
            name,
            cartaBackend.home,
            readRestoreEnd,
            { summarize: summarizeCatalogs, saved: onDisk },
        );
        await recorder.stage('restore-end', { atEnd, requests });
        // The restore ends with both catalogs, the selection of the linked one, and both plots of it.
        expect(atEnd).toEqual({
            frames: ['catalog-image.fits'],
            catalogs: [
                { file: OTHER, selected: 0 },
                { file: LINKED, selected: topBin.length },
            ],
            plots: PLOTS,
        });
        // The checks below only read the app, and wait for the rows and the overlay to arrive.
        await expectLinkedSelection(page);
        await expect(() => expectHistogramBars(page, kept, topBinNames)).toPass(
            { timeout: 10_000 },
        );
        await expect(
            plotWidget(page, 'scatter').getByTestId('catalog-plot-info'),
        ).toContainText(magStatistic(topBin));
        const plotsObserved = await readApp(page, readPlots);
        await recorder.stage(
            'first-observation',
            { linked: await readApp(page, readLinked), plots: plotsObserved },
            crops(),
        );
        expect(plotsObserved).toEqual(plotsBefore);

        // First action: close the floating histogram. The scatter, the table and the overlay keep
        // the selection, and the scatter keeps its statistic.
        await page
            .getByTestId(
                (await plotTitle(page, 'Histogram').getAttribute(
                    'data-testid',
                ))!.replace(/-title$/, '-close-button'),
            )
            .click();
        await expect(plot(page, 'histogram')).toHaveCount(0);
        await page.mouse.move(0, 0);
        await expectLinkedSelection(page);
        expect(
            (await readApp(page, readPlots)).map((p: any) => p.plotType),
        ).toEqual(['2D scatter']);
        await recorder.stage(
            'after-close',
            {
                linked: await readApp(page, readLinked),
                plots: await readApp(page, readPlots),
            },
            crops(),
        );
    });
});
