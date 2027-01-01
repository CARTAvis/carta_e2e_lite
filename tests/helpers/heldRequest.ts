import { expect, type Page } from '../../fixtures';
import { type BackendGate } from './workspace';

export type RegionChange =
    | { kind: 'moved'; controlPoints: { x: number; y: number }[] }
    | { kind: 'deleted' };

/**
 * Changes the only region of the active image while the gate holds a request over this region, and
 * then lets the request go to the backend. The request has the shape that the region had, so the
 * change must not reach the result.
 */
export async function changeRegionOfHeldRequest(
    page: Page,
    gate: BackendGate,
    change: RegionChange,
) {
    await expect
        .poll(() => gate.pending, { message: 'the request is held' })
        .toBe(1);
    await page.evaluate((change) => {
        const { regionSet } = (window as any).app.activeFrame;
        const region = regionSet.regions.find((r: any) => r.regionId > 0);
        if (change.kind === 'moved')
            region.setControlPoints(change.controlPoints);
        else regionSet.deleteRegion(region);
    }, change);
    gate.release();
}

/** The points of the region that an image records with the request that made it. */
export const recordedPoints = (page: Page, filename: string) =>
    page.evaluate(
        (filename) =>
            (window as any).app.frames
                .find((f: any) => f.filename === filename)
                .generation.request.input.region.shape.controlPoints.map(
                    ({ x, y }: any) => ({ x, y }),
                ),
        filename,
    );
