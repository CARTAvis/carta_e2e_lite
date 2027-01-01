import type { Page } from '../../fixtures';

/** The number of pixels with a value that the image view has for the shown plane, and the smallest one. */
export const drawnPixels = (page: Page, index = 0, channel?: number) =>
    page.evaluate(
        ({ index, channel }) => {
            const { app } = window as any;
            const frame = app.frames[index];
            const { fileId } = frame.frameInfo;
            const plane = {
                fileId,
                channel: channel ?? frame.shownChannel,
                stokes: frame.shownStokes,
            };
            // The whole image is one tile.
            const [tile] = frame.requiredTiles[0].map((t: any) => t.encode());
            // The page gives the pixels to the GPU, so read them back.
            const { tileService } = app;
            const drawn = tileService.getTile(tile, plane, true);
            const values: number[] = [];
            if (drawn && !drawn.data) {
                const { gl } = tileService;
                const { texture, offset } =
                    tileService.getTileTextureParameters(drawn);
                const pixels = new Float32Array(drawn.width * drawn.height * 4);
                const framebuffer = gl.createFramebuffer();
                gl.getExtension('EXT_color_buffer_float');
                gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
                gl.framebufferTexture2D(
                    gl.FRAMEBUFFER,
                    gl.COLOR_ATTACHMENT0,
                    gl.TEXTURE_2D,
                    texture,
                    0,
                );
                gl.readPixels(
                    offset.x,
                    offset.y,
                    drawn.width,
                    drawn.height,
                    gl.RGBA,
                    gl.FLOAT,
                    pixels,
                );
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.deleteFramebuffer(framebuffer);
                for (let i = 0; i < pixels.length; i += 4)
                    // The shaders take the most negative number for NaN.
                    if (pixels[i] > -1e38) values.push(pixels[i]);
            }
            return {
                count: values.length,
                min: Number(Math.min(...values).toFixed(1)),
            };
        },
        { index, channel },
    );
