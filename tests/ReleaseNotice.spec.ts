import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

// The frontend asks GitHub for the releases at startup. Versions far above the
// running one keep the test independent of the frontend's own version.
const STABLE = 'v99.0.0';
const NEXT_STABLE = 'v99.0.1';
const BETA = 'v99.1.0-beta.1';
const RELEASES_URL = 'https://api.github.com/repos/CARTAvis/carta/releases';

async function serveReleases(page: Page, ...tags: string[]) {
    await page.unroute(RELEASES_URL);
    await page.route(RELEASES_URL, (route) =>
        route.fulfill({
            json: tags.map((tag) => ({
                tag_name: tag,
                prerelease: tag.includes('beta'),
            })),
        }),
    );
}

/**
 * Makes the next loads of the frontend report a stable version. The version is
 * a constant in the build, so this replaces it in the scripts that are served.
 */
async function runAsStable(page: Page) {
    const version: string = await page.evaluate(
        () => (window as any).app.frontendVersion,
    );
    const stable = version.split('-')[0];
    await page.route('**/static/js/*.js', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replaceAll(
            `"${version}"`,
            `"${stable}"`,
        );
        await route.fulfill({ response, body });
    });
    await reload(page);
    expect(await page.evaluate(() => (window as any).app.frontendVersion)).toBe(
        stable,
    );
}

const noticeButton = (page: Page) =>
    page
        .locator('.root-menu')
        .getByRole('button')
        .filter({ has: page.locator('[data-icon="envelope"]') });
const notice = (page: Page) => page.locator('.new-release');

/** Reloads with the preferences that the backend saved, and waits for the release check. */
async function reload(page: Page) {
    const checked = page.waitForResponse(RELEASES_URL);
    await page.reload();
    await (await checked).finished();
    // The check runs last at startup, and its result needs one more render.
    await page.evaluate(
        () =>
            new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
    );
}

async function open(page: Page) {
    await expect(noticeButton(page)).toBeVisible();
    await noticeButton(page).click();
    await expect(notice(page)).toBeVisible();
}

/** Clicks OK, and waits until the backend has saved each of the given preferences. */
async function dismiss(page: Page, ...keys: string[]) {
    const saved = keys.map((key) =>
        page.waitForResponse(
            (response) =>
                response.request().method() === 'PUT' &&
                (response.request().postData() ?? '').includes(`"${key}"`),
        ),
    );
    await notice(page).getByRole('button', { name: 'OK' }).click();
    for (const response of await Promise.all(saved))
        expect(response.ok()).toBe(true);
    await expect(noticeButton(page)).toHaveCount(0);
}

test.describe('Release Notice', () => {
    test.beforeEach(async ({ page }) => {
        await serveReleases(page, BETA, STABLE);
        await new PlaywrightDevPage(page).goto();
    });

    test.afterEach(async ({ page }) => {
        await new PlaywrightDevPage(page).resetAllPreferences();
    });

    // https://github.com/CARTAvis/carta-frontend/issues/2718
    // Development and beta builds have a pre-release version, such as 6.1.0-dev.
    test('shows a stable release and a newer beta to a beta version, and announces the next stable release after both are dismissed', async ({
        page,
    }) => {
        await open(page);
        await expect(notice(page)).toContainText(`New release: ${STABLE}`);
        await expect(notice(page)).toContainText(`New beta release: ${BETA}`);
        await dismiss(page, 'latestRelease', 'latestBetaRelease');

        await reload(page);
        await expect(noticeButton(page)).toHaveCount(0);

        // Older than the dismissed beta, newer than the dismissed stable release.
        await serveReleases(page, NEXT_STABLE, BETA, STABLE);
        await reload(page);
        await open(page);
        await expect(notice(page)).toContainText(`New release: ${NEXT_STABLE}`);
        await expect(notice(page)).not.toContainText('beta');
    });

    test('shows only stable releases to a stable version', async ({ page }) => {
        await runAsStable(page);
        await serveReleases(page, BETA);
        await reload(page);
        await expect(noticeButton(page)).toHaveCount(0);

        await serveReleases(page, BETA, STABLE);
        await reload(page);
        await open(page);
        await expect(notice(page)).toContainText(`New release: ${STABLE}`);
        await expect(notice(page)).not.toContainText('beta');
    });
});
