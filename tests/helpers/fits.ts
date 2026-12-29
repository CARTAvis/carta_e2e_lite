import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fixtureFolder } from '../../utilities';

/** Makes a copy of a test image with other cards in the header. A value of undefined takes a card away. */
export function copyWithCards(
    source: string,
    copy: string,
    cards: Record<string, string | number | undefined>,
) {
    const data = readFileSync(path.join(fixtureFolder, source));
    for (const [key, value] of Object.entries(cards)) {
        let at = 0;
        while (data.toString('ascii', at, at + 8).trim() !== key) {
            if (data.toString('ascii', at, at + 8).trim() === 'END')
                throw new Error(`${source} has no ${key}`);
            at += 80;
        }
        const card =
            value === undefined
                ? 'COMMENT'
                : `${key.padEnd(8)}= ${typeof value === 'string' ? `'${value.padEnd(8)}'` : String(value).padStart(20)}`;
        data.write(card.padEnd(80), at, 'ascii');
    }
    writeFileSync(copy, data);
}
