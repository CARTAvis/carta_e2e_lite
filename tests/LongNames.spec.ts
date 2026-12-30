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
