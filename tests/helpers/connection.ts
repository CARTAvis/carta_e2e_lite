import { expect, type Page, type WebSocketRoute } from '../../fixtures';
import { pixel } from '../../utilities';
import { eventOf, fileIdOfResult, icdEvent } from './icd';

/** One message, with the WebSocket connection that it went over. The connections of a page count from 1. */
interface LinkMessage {
    connection: number;
    body: Buffer;
}
type Matcher = (message: Buffer) => boolean;
export const isEvent =
    (event: number): Matcher =>
    (message) =>
        eventOf(message) === event;

/** The connection of one page to its backend, which a test can break. The backend itself goes on. */
export class BackendLink {
    connections = 0;
    /** What the page sent, also what is held. */
    readonly sent: LinkMessage[] = [];
    /** What the backend sent and the page was given. */
    readonly received: LinkMessage[] = [];
    private client?: WebSocketRoute;
    private server?: WebSocketRoute;
    private isBlocked = false;
    private isSilent = false;
    private shouldHold: Matcher = () => false;
    private heldMessages: (() => void)[] = [];
    private isHoldingAnswers = false;
    private heldAnswers: { body: Buffer; give: () => void }[] = [];
    /** Changes a message on its way to the backend. */
    changeSent: (message: Buffer) => Buffer = (message) => message;
    /** Changes a message on its way to the page. */
    changeReceived: (message: Buffer) => Buffer = (message) => message;

    async install(page: Page) {
        await page.routeWebSocket(
            (url) => url.hostname === 'localhost',
            (client) => {
                const connection = ++this.connections;
                if (this.isBlocked) {
                    client.close({ code: 1013, reason: 'Injected refusal' });
                    return;
                }
                const server = client.connectToServer();
                this.client = client;
                this.server = server;
                this.isSilent = false;
                client.onMessage((message) => {
                    if (this.isSilent) return;
                    if (!Buffer.isBuffer(message)) {
                        server.send(message);
                        return;
                    }
                    this.sent.push({ connection, body: message });
                    const send = () => server.send(this.changeSent(message));
                    if (this.shouldHold(message)) this.heldMessages.push(send);
                    else send();
                });
                server.onMessage((message) => {
                    if (this.isSilent) return;
                    if (!Buffer.isBuffer(message)) {
                        client.send(message);
                        return;
                    }
                    const body = this.changeReceived(message);
                    const give = () => {
                        this.received.push({ connection, body });
                        client.send(body);
                    };
                    if (this.isHoldingAnswers)
                        this.heldAnswers.push({ body, give });
                    else give();
                });
            },
        );
    }
    /** The messages of the last connection that the page sent. */
    sentNow(matches: Matcher) {
        return this.sent
            .filter((m) => m.connection === this.connections && matches(m.body))
            .map((m) => m.body);
    }
    /** Holds the messages of the page that match, until `release`. A lost connection takes them with it. */
    hold(matches: Matcher) {
        this.shouldHold = matches;
    }
    get held() {
        return this.heldMessages.length;
    }
    release() {
        this.shouldHold = () => false;
        this.heldMessages.splice(0).forEach((send) => send());
    }
    /** Holds everything that the backend sends, in its order, until `releaseAnswers`. A lost connection takes it with it. */
    holdAnswers() {
        this.isHoldingAnswers = true;
    }
    get heldBodies() {
        return this.heldAnswers.map(({ body }) => body);
    }
    get numHeldAnswers() {
        return this.heldAnswers.length;
    }
    /** Gives the page the first `count` answers that are held, and goes on to hold the others. */
    releaseFirstAnswers(count: number) {
        this.heldAnswers.splice(0, count).forEach(({ give }) => give());
    }
    releaseAnswers() {
        this.isHoldingAnswers = false;
        this.heldAnswers.splice(0).forEach(({ give }) => give());
    }
    disconnect() {
        this.isHoldingAnswers = false;
        this.heldAnswers = [];
        this.heldMessages = [];
        this.shouldHold = () => false;
        this.client!.close({ code: 1012, reason: 'Injected connection loss' });
        this.server!.close();
    }
    /** Lets no message through in either direction, while the connection stays open. */
    silence() {
        this.isSilent = true;
    }
    /** Refuses new connections. */
    block(value: boolean) {
        this.isBlocked = value;
    }
}

export const retryAlert = (page: Page) => page.getByRole('alertdialog');
export const restoreDialog = (page: Page) =>
    page.getByRole('dialog', { name: 'Restoring the session' });

export async function retry(page: Page) {
    await expect(retryAlert(page)).toContainText(
        'disconnected from the server',
    );
    await retryAlert(page)
        .getByRole('button', { name: 'Retry', exact: true })
        .click();
}

/** Waits until the session is restored on a connection. */
export async function restored(page: Page, link: BackendLink, connection = 2) {
    await expect
        .poll(
            async () => ({
                connections: link.connections,
                ...(await page.evaluate(() => {
                    const { app } = window as any;
                    return {
                        status: app.backendService.connectionStatus,
                        isRestoring: app.isResumingSession,
                    };
                })),
            }),
            { timeout: 30_000 },
        )
        .toEqual({ connections: connection, status: 2, isRestoring: false });
}

/** Loses the connection, clicks Retry and waits until the session is restored. */
export async function reconnect(page: Page, link: BackendLink) {
    const next = link.connections + 1;
    link.disconnect();
    await retry(page);
    await restored(page, link, next);
}

/**
 * The value of a pixel of an image, which the backend gives on the last connection. The cursor first
 * goes elsewhere, so that a value from before the connection does not count.
 */
export async function freshValueAt(
    page: Page,
    link: BackendLink,
    filename: string,
    x: number,
    y: number,
) {
    const id = await page.evaluate((filename) => {
        const { app } = window as any;
        const frame = app.frames.find((f: any) => f.filename === filename);
        app.updateActiveImageByFrame(frame);
        return frame.frameInfo.fileId as number;
    }, filename);
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.activeFrame.filename),
        )
        .toBe(filename);
    await pixel(page, x === 0 ? 1 : 0, 0, true);
    const value = (await pixel(page, x, y, true)) as number;
    expect(
        link.received.some(
            ({ connection, body }) =>
                connection === link.connections &&
                eventOf(body) === icdEvent.regionAnalysisData &&
                fileIdOfResult(body) === id,
        ),
        `the backend gives values of ${filename} on connection ${link.connections}`,
    ).toBe(true);
    return value;
}
