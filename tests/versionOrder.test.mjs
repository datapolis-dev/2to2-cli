// Run with: npm test (in cli/)
import assert from 'node:assert/strict';
import test from 'node:test';

import { compareReleases } from '../src/release/versionOrder.mjs';

test('releases compare by semantic-version precedence, pre-releases included', () => {
  assert.equal(compareReleases('1.0.0', '1.0.0'), 0);
  assert.equal(compareReleases('1.2.0', '1.10.0'), -1);
  assert.equal(compareReleases('v2.0.0', '1.99.99'), 1);
  assert.equal(compareReleases('1.0.0-rc.1', '1.0.0-rc.2'), -1);
  assert.equal(compareReleases('1.0.0-rc.2', '1.0.0-rc.10'), -1);
  assert.equal(compareReleases('1.0.0-rc.2', '1.0.0'), -1);
  assert.equal(compareReleases('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareReleases('1.0.0+build.5', '1.0.0'), 0);
});

test('anything that is not a version compares as null', () => {
  assert.equal(compareReleases('1.0', '1.0.0'), null);
  assert.equal(compareReleases('1.0.0', undefined), null);
});
