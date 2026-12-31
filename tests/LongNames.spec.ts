import { expect, test } from '../fixtures';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
    fixtureBrowserPath,
    fixtureFolder,
    PlaywrightDevPage,
} from '../utilities';
import {
    closeDialog,
    closeWidgets,
    dialogs,
    inEachTab,
    layoutProblems,
    openDialog,
    openWidget,
    widgetTypes,
} from './helpers/layout';

/** A name as the ALMA pipeline and a few later steps make it */
const name =
    'member.uid___A001_X1284_X1a3.J0423-0120_target.spw25_27_29_31.cube.I.manual.selfcal.robust0.5.uvtaper0.3arcsec.pbcor.regridded.smoothed_to_common_beam.subimage.channel_averaged.fits';

test('Many images with long names do not push other content out of the windows', async ({
    page,
}) => {
    test.setTimeout(120_000);
    const folder = mkdtempSync(
        path.join(path.dirname(fixtureFolder), 'long-names-'),
    );
    try {
        copyFileSync(
            path.join(fixtureFolder, 'cube.fits'),
            path.join(folder, name),
        );
        await new PlaywrightDevPage(page).goto();
        await page.evaluate(
            async ([folder, name]) => {
                const { app } = window as any;
                app.fileBrowserStore.hideFileBrowser();
                for (let i = 0; i < 12; i++)
                    await app.appendFile(
                        folder,
                        name,
                        '',
                        false,
                        i === 11,
                        true,
                    );
            },
            [
                `${path.posix.dirname(fixtureBrowserPath)}/${path.basename(folder)}`,
                name,
            ],
        );
        await expect
            .poll(() => page.evaluate(() => (window as any).app.frames.length))
            .toBe(12);

        expect(
            await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
            ),
        ).toBe(true);
        for (const type of widgetTypes) {
            await openWidget(page, type);
            const widget = page.locator('.floating-widget').last();
            await expect
                .poll(() => inEachTab(widget, () => layoutProblems(widget)), {
                    message: type,
                })
                .toEqual([]);
            await closeWidgets(page);
        }
        for (const id of dialogs) {
            const dialog = await openDialog(page, id);
            await expect
                .poll(() => inEachTab(dialog, () => layoutProblems(dialog)), {
                    message: id,
                })
                .toEqual([]);
            await closeDialog(page, id);
        }
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test('The Image List shows the part of a long name that differs from the others', async ({
    page,
}) => {
    const folder = mkdtempSync(
        path.join(path.dirname(fixtureFolder), 'long-names-'),
    );
    const bands = ['band3', 'band6', 'band7'];
    const names = bands.map((band) => name.replace('spw25_27_29_31', band));
    try {
        for (const name of names)
            copyFileSync(
                path.join(fixtureFolder, 'cube.fits'),
                path.join(folder, name),
            );
        await new PlaywrightDevPage(page).goto();
        await page.evaluate(
            async ([folder, ...names]) => {
                const { app } = window as any;
                app.fileBrowserStore.hideFileBrowser();
                for (const name of names)
                    await app.appendFile(folder, name, '', false, true, true);
            },
            [
                `${path.posix.dirname(fixtureBrowserPath)}/${path.basename(folder)}`,
                ...names,
            ],
        );
        await openWidget(page, 'layer-list');
        const list = page.locator('.floating-widget').last();
        for (const [i, band] of bands.entries()) {
            const cell = list.getByTestId(`image-list-${i}-image-name`);
            await expect(cell).toContainText('…');
            await expect(cell).toContainText(band);
            // The text is not longer than its place.
            expect(
                await cell
                    .locator('span')
                    .evaluate((span) => span.scrollWidth <= span.clientWidth),
            ).toBe(true);
        }

        // The shortened name follows the width of its column.
        const cell = list.getByTestId('image-list-0-image-name');
        const before = (await cell.textContent())!;
        const edge = (await list
            .locator(
                '.bp6-table-column-headers .bp6-table-resize-handle-target',
            )
            .first()
            .boundingBox())!;
        await page.mouse.move(edge.x + edge.width / 2, edge.y + 10);
        await page.mouse.down();
        await page.mouse.move(edge.x + 120, edge.y + 10, { steps: 5 });
        await page.mouse.up();
        await expect
            .poll(async () => (await cell.textContent())!.length)
            .toBeGreaterThan(before.length);
        await expect(cell).toContainText('band3');

        // The closed lists of the images show the same parts. The open list has the whole names.
        const dialog = await openDialog(page, 'contour-dialog');
        const select = dialog.getByTestId('contour-data-source-dropdown');
        for (const [i, band] of bands.entries()) {
            await select.selectOption({ label: `${i}: ${names[i]}` });
            await expect(
                select.locator('xpath=../..').locator('.image-select-text'),
            ).toHaveText(new RegExp(`^${i}.*…${band}…`));
        }
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});
