import { type Page } from '../../fixtures';
import { LayoutName, PlaywrightDevPage } from '../../utilities';

/** Runs a method of the scripting API in the page. Gives the message of the error when it throws. */
export const call = (page: Page, method: string, ...args: unknown[]) =>
    page.evaluate(
        async ({ method, args }) => {
            try {
                return await (window as any).app.scripting[method](...args);
            } catch (error) {
                return (error as Error).message;
            }
        },
        { method, args },
    );

/** Opens CARTA without a widget that could ask for the data, and gives the file ID of the image. */
export async function openImage(
    page: Page,
    file: string,
    preferences: Record<string, unknown> = {},
) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto(LayoutName.Default, preferences);
    await carta.loadImage(file);
    return page.evaluate(
        () => (window as any).app.activeFrame.frameInfo.fileId as number,
    );
}

/** The connected areas of a color in an image: their centers from the bottom left, and their sizes in pixels. */
export const colorBlobs = (page: Page, dataUrl: string, rgb: number[]) =>
    page.evaluate(
        async ({ dataUrl, rgb }) => {
            const image = new Image();
            image.src = dataUrl;
            await image.decode();
            const { width, height } = image;
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(0, 0, width, height);
            const isColor = (i: number) =>
                rgb.every((c, k) => Math.abs(data[4 * i + k] - c) < 40);
            const seen = new Uint8Array(width * height);
            const blobs: { x: number; y: number; size: number }[] = [];
            for (let start = 0; start < width * height; start++) {
                if (seen[start] || !isColor(start)) continue;
                const stack = [start];
                seen[start] = 1;
                let [x, y, size] = [0, 0, 0];
                while (stack.length) {
                    const i = stack.pop()!;
                    const [px, py] = [i % width, Math.floor(i / width)];
                    x += px;
                    y += height - 1 - py;
                    size++;
                    for (const [dx, dy] of [
                        [1, 0],
                        [-1, 0],
                        [0, 1],
                        [0, -1],
                    ]) {
                        const [nx, ny] = [px + dx, py + dy];
                        const next = ny * width + nx;
                        if (
                            nx >= 0 &&
                            ny >= 0 &&
                            nx < width &&
                            ny < height &&
                            !seen[next] &&
                            isColor(next)
                        ) {
                            seen[next] = 1;
                            stack.push(next);
                        }
                    }
                }
                // Smaller areas are the smooth edges of a shape.
                if (size > 4) blobs.push({ x: x / size, y: y / size, size });
            }
            return blobs;
        },
        { dataUrl, rgb },
    );
