import { test, expect } from '../fixtures';
import { fixtureRelativePath, PlaywrightDevPage } from '../utilities';

test.describe('CARTA Snippets', () => {
    test('Image properties', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        const viewerCanvas = page.getByTestId('viewer-div');

        // Boot up CARTA application
        await carta.goto();
        await carta.setTestPreferences();

        await carta.fillSnippetInput(`
const file = await app.openFile("./${fixtureRelativePath}", "M17_SWex.fits");
file.setCenter(100, 100);
file.setCenterWcs("18:20:09.52", "-16:10:09.8");
file.fitZoom(); file.zoomToSizeX(2000);
file.zoomToSizeY(500);
file.zoomToSizeXWcs(\`15'\`);
file.zoomToSizeYWcs(\`120"\`);
file.setChannel(12);
        `);
        await page
            .getByTestId('animator-0-header-title')
            .getByText('Animator')
            .click();
        await expect(
            page.getByTestId('animator-slider').getByRole('slider'),
        ).toContainText('12');
        await carta.screenShot(viewerCanvas, 'snippets-image-properties.png');

        await carta.fillSnippetInput(`
const file = await app.openFile("./${fixtureRelativePath}", "IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits");
file.setStokes(2); file.setStokesByIndex(2);
file.renderConfig.setCustomScale(-0.02, 0.03);
file.renderConfig.setPercentileRank(90);
file.renderConfig.setScaling(1);
file.renderConfig.setColorMap("gray");
file.renderConfig.setInverted(true);
            `);
        await expect(page.getByTestId('animator-polarization-slider'))
            .toMatchAriaSnapshot(`
          - radio "Polarization"
          - text: Polarization Stokes I Stokes Q Stokes U Stokes V Ptotal Plinear PFtotal PFlinear Pangle
          - slider: Stokes U
          `);
        await expect(viewerCanvas).toHaveScreenshot(
            'snippets-image-properties2.png',
            { maxDiffPixelRatio: 0.03 },
        );

        await expect(viewerCanvas.locator('canvas').first()).toBeVisible();
    });

    test('Regions', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        const viewerCanvas = page.getByTestId('viewer-div');

        // Boot up CARTA application
        await carta.goto();
        await carta.setTestPreferences();

        await carta.fillSnippetInput(`
const file = await app.openFile("./${fixtureRelativePath}", "M17_SWex.fits");
console.log(file.regionSet.regions); console.log(file.regionSet.selectedRegion);
const regionSet = file.regionSet;
const region = await regionSet.addRegionAsync(3, [{x: 200, y: 300}, {x: 50, y: 100}]);
const region2 = await regionSet.addRegionAsync(1, [{x: 250, y: 300}, {x: 350, y: 400}]);
region.setCenter({x: 0, y: 0});
region.setSize({x: 100, y: 100});
region.setColor("#ffffff");
            `);
        await carta.screenShot(viewerCanvas, 'snippets-regions.png');
    });

    test('Moment images', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        const panelCanvas = page.locator('#image-panel-1-0 #overlay-canvas');

        // Boot up CARTA application
        await carta.goto();
        await carta.setTestPreferences();

        await carta.fillSnippetInput(`
// Open an image
const file = await app.openFile("./${fixtureRelativePath}", "M17_SWex.fits");

// Create a spectral profile settings widget
app.widgetsStore.createFloatingWidgetOfType("spectral-profiler");
app.widgetsStore.createFloatingSettingsWidget("", "spectral-profiler-0", "spectral-profiler");

// Get the SpectralProfileWidgetStore object
const spectralProfileWidget = app.widgetsStore.spectralProfileWidgets.get("spectral-profiler-0");

// Navigate to the moments tab
spectralProfileWidget.setSettingsTabId(3);

// Modify the configuration using SpectralProfileWidgetStore

spectralProfileWidget.clearSelectedMoments(); // remove default: integrated value of the spectrum
spectralProfileWidget.selectMoment(0); // mean value of the spectrum

// Generate a moment image
spectralProfileWidget.requestMoment();
            `);

        await carta.screenShot(panelCanvas, 'snippets-moment-images.png');
    });

    test('PV images', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        const panelCanvas = page.locator('#image-panel-1-0 #overlay-canvas');

        // Boot up CARTA application
        await carta.goto();
        await carta.setTestPreferences();

        await carta.fillSnippetInput(`
// Open an image
const file = await app.openFile("./${fixtureRelativePath}", "M17_SWex.fits");

// Create a line region across the image, which has 176 by 176 pixels
const region = await file.regionSet.addRegionAsync(1, [{x: 20, y: 20}, {x: 150, y: 150}]);

// Create a pv generator widget
app.widgetsStore.createFloatingWidgetOfType("pv-generator");

// Get the PvGeneratorWidgetStore object
const pvGeneratorWidget = app.widgetsStore.pvGeneratorWidgets.get("pv-generator-0");

// Generate a pv image
pvGeneratorWidget.setFileId(file.frameInfo.fileId);
pvGeneratorWidget.setRegionId(file.frameInfo.fileId, region.regionId);
pvGeneratorWidget.requestPV();
            `);
        await carta.screenShot(panelCanvas, 'snippets-pv-images.png');
    });

    test('Image fitting', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        // Boot up CARTA application
        await carta.goto();

        await carta.setTestPreferences();

        await carta.fillSnippetInput(`
// Open an image
const file = await app.openFile("./${fixtureRelativePath}", "dice_four.fits");

// Display the fitting widget
app.dialogStore.showDialog("fitting-dialog");

// Set the number of Gaussian components
app.imageFittingStore.setComponents(4);

// Option 1: Fit the image with auto generated initial values
app.imageFittingStore.fitImage();

// Option 2: Fit the image without auto generated initial values
app.imageFittingStore.setIsAutoInitVal(false);

const component1 = app.imageFittingStore.components[0];
component1.setCenterX(25);
component1.setCenterY(75);
component1.setAmplitude(0.1);
component1.setFwhmX(5);
component1.setFwhmY(5);
component1.setPa(0);

const component2 = app.imageFittingStore.components[1];
component2.setCenterX(75);
component2.setCenterY(75);
component2.setAmplitude(0.1);
component2.setFwhmX(10);
component2.setFwhmY(10);
component2.setPa(0);

const component3 = app.imageFittingStore.components[2];
component3.setCenterX(25);
component3.setCenterY(25);
component3.setAmplitude(0.1);
component3.setFwhmX(5);
component3.setFwhmY(5);
component3.setPa(0);

const component4 = app.imageFittingStore.components[3];
component4.setCenterX(75);
component4.setCenterY(25);
component4.setAmplitude(0.1);
component4.setFwhmX(5);
component4.setFwhmY(5);
component4.setPa(0);

app.imageFittingStore.fitImage();
        `);

        const fittingResult = page.getByTestId('image-fitting-result-tab');
        await expect(fittingResult).toContainText('Component #4', {
            timeout: 60000,
        });
        await expect(fittingResult).not.toContainText('Component #5');
        const fittingText = await fittingResult.innerText();
        const amplitudes = [
            ...fittingText.matchAll(/Amplitude\s*=\s*([-+\d.eE]+)/g),
        ].map((match) => Number(match[1]));
        const widths = [
            ...fittingText.matchAll(
                /FWHM (?:Major|Minor) Axis\s*=\s*([-+\d.eE]+)/g,
            ),
        ].map((match) => Number(match[1]));
        expect(amplitudes).toHaveLength(4);
        expect(widths).toHaveLength(8);
        for (const value of [...amplitudes, ...widths]) {
            expect(Number.isFinite(value)).toBe(true);
            expect(value).toBeGreaterThan(0);
        }

        await page
            .getByTestId('image-view-header-multipanel-view-switch')
            .click();
        await page.getByTestId('image-view-header-next-page-button').click();
        await carta.screenShot(
            page.locator('.region-stage > .konvajs-content > canvas'),
            'snippets-image-fitting-model.png',
        );
        await page.getByTestId('image-view-header-next-page-button').click();
        await carta.screenShot(
            page.locator('.region-stage > .konvajs-content > canvas'),
            'snippets-image-fitting-residuals.png',
        );
    });

    test('Color blending', async ({ page }) => {
        const viewerCanvas = page.getByTestId('viewer-div');
        const panelCanvas11 = page.locator('#image-panel-1-0 #overlay-canvas');

        const carta = new PlaywrightDevPage(page);

        // Boot up CARTA application
        await carta.goto();

        await carta.setTestPreferences();

        await carta.fillSnippetInput(`
// Open three images
const file1 = await app.openFile("./${fixtureRelativePath}", "m16_f0770w.fits");
const file2 = await app.appendFile("./${fixtureRelativePath}", "m16_f1130w.fits");
const file3 = await app.appendFile("./${fixtureRelativePath}", "m16_f1500w.fits");

// Match images
file2.setSpatialReference(file1);
file3.setSpatialReference(file1);

// Create a color blended image
const colorBlendingStore = app.imageViewConfigStore.createColorBlending();
console.log(colorBlendingStore.frames.length); // 3
            `);

        await carta.screenShot(panelCanvas11, 'snippets-color-blending1.png');

        await carta.fillSnippetInput(`
// Open three images
const file1 = await app.openFile("./${fixtureRelativePath}", "m16_f0770w.fits");
const file2 = await app.appendFile("./${fixtureRelativePath}", "m16_f1130w.fits");
const file3 = await app.appendFile("./${fixtureRelativePath}", "m16_f1500w.fits");

// Match images
file2.setSpatialReference(file1);
file3.setSpatialReference(file1);

// Create a color blended image
const colorBlendingStore = app.imageViewConfigStore.createColorBlending();
console.log(colorBlendingStore.frames.length); // 3
app.imageViewConfigStore.removeColorBlending(colorBlendingStore);
            `);

        await carta.screenShot(viewerCanvas, 'snippets-color-blending2.png');

        await carta.fillSnippetInput(`
// Open three images
const file1 = await app.openFile("./${fixtureRelativePath}", "m16_f0770w.fits");
const file2 = await app.appendFile("./${fixtureRelativePath}", "m16_f1130w.fits");
const file3 = await app.appendFile("./${fixtureRelativePath}", "m16_f1500w.fits");

// Match images
file2.setSpatialReference(file1);
file3.setSpatialReference(file1);

// Create a color blended image
const colorBlendingStore = app.imageViewConfigStore.createColorBlending();

// Add a new layer
const file4 = await app.appendFile("./${fixtureRelativePath}", "m16_f0444w.fits");
file4.setSpatialReference(file1);
colorBlendingStore.addSelectedFrame(file4);

// Delete a layer
colorBlendingStore.deleteSelectedFrame(2); // The fourth layer (the third selected layer)

// Set alpha
colorBlendingStore.setAlpha(0, 0.5); // The base layer
colorBlendingStore.setAlpha(1, 0.7); // The second layer
            `);

        await carta.setMultiPanelLayout(2, 3);
        await carta.screenShot(viewerCanvas, 'snippets-color-blending3.png');
    });
});

const scriptingTest = test.extend<{}, { scripting: boolean }>({
    scripting: [true, { scope: 'worker' }],
});
scriptingTest(
    'The scripting bridge recovers after an invalid map projection',
    async ({ page, request }) => {
        await new PlaywrightDevPage(page).goto();
        await page.waitForFunction(
            () => (window as any).app.backendService.sessionId > 0,
        );
        const session_id = await page.evaluate(() => {
            const app = (window as any).app;
            app.sampleProfiles = new Map([
                ['a', { samples: new Float32Array([-1.5, 0, 2]) }],
                ['b', { samples: new Float32Array([4, 8]) }],
            ]);
            return app.backendService.sessionId;
        });
        async function project(return_path: string) {
            const result = await request.post(
                new URL('/api/scripting/action', page.url()).href,
                {
                    data: {
                        session_id,
                        path: '',
                        action: 'fetchParameter',
                        parameters: [
                            {
                                macroTarget: '',
                                macroVariable: 'sampleProfiles',
                            },
                        ],
                        async: false,
                        return_path,
                    },
                },
            );
            expect(result.ok()).toBe(true);
            return result.json();
        }
        const expected = {
            success: true,
            response: { a: [-1.5, 0, 2], b: [4, 8] },
        };
        expect(await project('samples')).toEqual(expected);
        for (const path of ['samples.missing', 'samples[']) {
            expect(await project(path)).toEqual({
                success: false,
                message: 'Response path not found: ' + path,
            });
        }
        expect(await project('samples')).toEqual(expected);
    },
);
