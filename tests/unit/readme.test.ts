import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { dependencies } from '../../package.json';
import { csp } from '../../vite.config';

it.each(['README.md', 'public/licenses.txt'])('%s names every part that is shipped', (file) => {
  const text = readFileSync(file, 'utf8');
  for (const [name, version] of Object.entries(dependencies)) {
    expect(text).toMatch(new RegExp(`${name}\\W+${version.replaceAll('.', '\\.')}`));
  }
});

it('shows the policy that other web servers have to send', () => {
  expect(readFileSync('README.md', 'utf8')).toContain(`Content-Security-Policy: ${csp(false)}\n`);
});
