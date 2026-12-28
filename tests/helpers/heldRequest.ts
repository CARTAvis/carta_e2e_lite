import { expect, type Page } from '../../fixtures';
import { backendEvent, type BackendGate, frontendEvent } from './workspace';

export type RegionChange =
    | { kind: 'moved'; controlPoints: { x: number; y: number }[] }
    | { kind: 'deleted' };

/**
 * Changes the only region of the active image while the gate holds a request over this region, and
 * then lets the request go to the backend. The backend knows the change before it gets the request.
 * So a request that only named the region would be answered for the changed region.
 */
export async function changeRegionOfHeldRequest(
    page: Page,
    gate: BackendGate,
    change: RegionChange,
) {
    await expect
        .poll(() => gate.pending, { message: 'the request is held' })
        .toBe(1);
    const mark = gate.mark();
    await page.evaluate((change) => {
        const { regionSet } = (window as any).app.activeFrame;
        const region = regionSet.regions.find((r: any) => r.regionId > 0);
        if (change.kind === 'moved')
            region.setControlPoints(change.controlPoints);
        else regionSet.deleteRegion(region);
    }, change);
    const [direction, event] =
        change.kind === 'moved'
            ? (['received', backendEvent.regionAck] as const)
            : (['sent', frontendEvent.removeRegion] as const);
    await expect
        .poll(
            () =>
                gate
                    .trafficSince(mark)
                    .some(
                        (m) => m.direction === direction && m.event === event,
                    ),
            { message: `the backend knows that the region was ${change.kind}` },
        )
        .toBe(true);
    gate.release();
}

/** The points of the region that an image records with the request that made it. */
export const recordedPoints = (page: Page, filename: string) =>
    page.evaluate(
        (filename) =>
            (window as any).app.frames
                .find((f: any) => f.filename === filename)
                .generation.request.regionShape.controlPoints.map(
                    ({ x, y }: any) => ({ x, y }),
                ),
        filename,
    );
