import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs the specs changed on this branch (and uncommitted ones) with no
// retries, several times, so a new or edited test that is flaky fails here
// instead of after merge. Usage:
//   npm run check-flaky [-- --base origin/master --repeat 3 <playwright args>]
const require = createRequire(import.meta.url);
const projectRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
);
const args = process.argv.slice(2);
const take = (name, fallback) => {
    const index = args.indexOf(name);
    if (index === -1) return fallback;
    const [, value] = args.splice(index, 2);
    return value;
};
const base = take('--base', 'origin/master');
const repeat = take('--repeat', '3');

const git = (...gitArgs) => {
    const result = spawnSync('git', gitArgs, {
        cwd: projectRoot,
        encoding: 'utf8',
    });
    if (result.status !== 0) {
        process.stderr.write(result.stderr);
        process.exit(1);
    }
    return result.stdout.split('\n').filter(Boolean);
};
const changed = new Set([
    ...git('diff', '--name-only', `${base}...HEAD`),
    ...git('diff', '--name-only', 'HEAD'),
    ...git('ls-files', '--others', '--exclude-standard'),
]);
const specs = [...changed].filter(
    (file) => file.startsWith('tests/') && file.endsWith('.spec.ts'),
);
if (!specs.length) {
    console.log(`[check-flaky] No spec changed against ${base}.`);
    process.exit(0);
}
console.log(
    `[check-flaky] Running ${specs.join(', ')} ${repeat} times, no retries.`,
);
const result = spawnSync(
    process.execPath,
    [
        require.resolve('@playwright/test/cli'),
        'test',
        '--retries=0',
        `--repeat-each=${repeat}`,
        ...args,
        ...specs,
    ],
    {
        cwd: projectRoot,
        env: { PLAYWRIGHT_HTML_OPEN: 'never', ...process.env },
        stdio: 'inherit',
    },
);
process.exit(result.status ?? 1);
