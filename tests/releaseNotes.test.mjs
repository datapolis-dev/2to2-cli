// The release notes the release workflow publishes: one version's section of CHANGELOG.md.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { releaseNotes } from '../build/releaseNotes.mjs';

const CHANGELOG = [
  '# Changelog',
  '',
  'Intro text.',
  '',
  '## 1.1.0',
  '',
  '- Second.',
  '',
  '### Fixed',
  '',
  '- A fix.',
  '',
  '## 1.0.0',
  '',
  '- First.',
  '',
  '## 0.9.0',
  '',
].join('\r\n');

test('the notes are the section of the version, up to the next section', () => {
  assert.equal(releaseNotes(CHANGELOG, '1.1.0'), '- Second.\n\n### Fixed\n\n- A fix.');
  assert.equal(releaseNotes(CHANGELOG, 'v1.0.0'), '- First.');
});

test('a missing or empty section gives nothing', () => {
  assert.equal(releaseNotes(CHANGELOG, '2.0.0'), null);
  assert.equal(releaseNotes(CHANGELOG, '0.9.0'), null);
  assert.equal(releaseNotes(CHANGELOG, '1.0'), null);
});

test('the changelog has notes for its newest section', () => {
  const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const newest = /^## (\S+)\s*$/m.exec(changelog)[1];
  assert.ok(releaseNotes(changelog, newest));
});
