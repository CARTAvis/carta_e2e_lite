import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

dotenv.config({
    path: fileURLToPath(new URL('../setting.env', import.meta.url)),
    quiet: true,
});

const testGroups = [
    {
        name: 'test-group1',
        testMatch: [
            '**/Animator.spec.ts',
            '**/AnalysisWidgets.spec.ts',
            '**/Catalog.spec.ts',
            '**/CatalogSave.spec.ts',
            '**/CatalogFormats.spec.ts',
            '**/CatalogPlots.spec.ts',
            '**/ClipRules.spec.ts',
            '**/Mask.spec.ts',
            '**/NumberFormat.spec.ts',
            '**/RasterDisplay.spec.ts',
            '**/SettingsPanels.spec.ts',
            '**/WindowLayout.spec.ts',
            '**/Contrast.spec.ts',
            '**/LongNames.spec.ts',
            '**/Contours.spec.ts',
            '**/CursorInfo.spec.ts',
            '**/Histogram.spec.ts',
            '**/RegionsAndCatalogs.spec.ts',
            '**/ReportedProblems.spec.ts',
        ],
    },
    {
        name: 'test-group2',
        testMatch: [
            '**/ExportImage.spec.ts',
            '**/FileBrowser.spec.ts',
            '**/FileFormats.spec.ts',
            '**/ImageFitting.spec.ts',
            '**/ImageLayer.spec.ts',
            '**/ImageViewer.spec.ts',
            '**/Layout.spec.ts',
            '**/LastSession.spec.ts',
            '**/LoadingFiles.spec.ts',
            '**/OnlineDataQuery.spec.ts',
            '**/OverlayTicks.spec.ts',
            '**/Workspace.spec.ts',
            '**/WorkspaceBackend.spec.ts',
            '**/WorkspaceCatalogFlow.spec.ts',
            '**/WorkspaceFullState.spec.ts',
            '**/WorkspaceOnlineCatalog.spec.ts',
            '**/WorkspaceGeneratedImages.spec.ts',
            '**/WorkspaceMatchedPv.spec.ts',
            '**/WorkspaceRegionFlow.spec.ts',
            '**/WorkspaceRendering.spec.ts',
            '**/WorkspaceRestoreWatch.spec.ts',
            '**/WorkspaceRoundTrip.spec.ts',
            '**/WorkspaceSnapshot.spec.ts',
            '**/WorkspaceStorage.spec.ts',
            '**/WorkspaceWriteback.spec.ts',
        ],
    },
    {
        name: 'test-group3',
        testMatch: [
            '**/Annulus.spec.ts',
            '**/ColorBlending.spec.ts',
            '**/ImageFrames.spec.ts',
            '**/Matching.spec.ts',
            '**/OutsideSky.spec.ts',
            '**/PVImage.spec.ts',
            '**/RegionAnalysis.spec.ts',
            '**/RegionFiles.spec.ts',
            '**/Regions.spec.ts',
            '**/ShownPlane.spec.ts',
            '**/Snippets.spec.ts',
            '**/Statistics.spec.ts',
            '**/Stokes.spec.ts',
            '**/VectorOverlay.spec.ts',
            '**/ExportVector.spec.ts',
            '**/ExportGeometry.spec.ts',
        ],
    },
    {
        name: 'test-group4',
        testMatch: ['**/MomentMap.spec.ts'],
    },
    {
        name: 'test-group5',
        testMatch: [
            '**/ChannelMap.spec.ts',
            '**/ScaleBar.spec.ts',
            '**/Beam.spec.ts',
            '**/Crosshair.spec.ts',
            '**/ChannelMapLines.spec.ts',
            '**/ImageAxes.spec.ts',
            '**/LightCurve.spec.ts',
            '**/Photometry.spec.ts',
            '**/Gwcs.spec.ts',
            '**/Conversions.spec.ts',
            '**/BackendConnection.spec.ts',
            '**/Reconnect.spec.ts',
            '**/Scripting.spec.ts',
            '**/LineProfiles.spec.ts',
            '**/Profilers.spec.ts',
            '**/ViewerWorkspace.spec.ts',
            '**/Preferences.spec.ts',
        ],
    },
];
const defaultWorkers = Number(process.env.workers ?? 6);
if (!Number.isSafeInteger(defaultWorkers) || defaultWorkers < 1) {
    throw new Error('workers in setting.env must be a positive integer');
}
const projectNames = testGroups.map(({ name }) => name);

export { defaultWorkers, projectNames, testGroups };
