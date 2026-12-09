// Run with: npm test (in cli/), or node --test "tests/*.test.mjs"
//
// A turn's user message as the session's model gets it: the user's words, the line the portal words for the files the
// message arrived with, and the images the portal handed over with the turn as image blocks — nothing fetched here.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { turnText, userMessageLine } from '../src/aiCreator/claude/claudeProcess.mjs';
import { ConversationPool } from '../src/aiCreator/claude/conversations.mjs';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');

const LINE = '[Attached files: dropdown.png (image, 12 KB), notes.md (markdown, 1 KB)]';

function turn(overrides = {}) {
  return {
    turnId: 'turn-1',
    conversationId: 'conversation-1',
    conversationIsNew: true,
    text: 'Why is the list empty?',
    screenContextJson: null,
    agentName: 'App Builder',
    attachmentsLine: LINE,
    images: [{ mediaType: 'image/png', data: PNG }],
    ...overrides,
  };
}

function contentOf(line) {
  assert.ok(line.endsWith('\n'), 'one JSON line per message');
  const message = JSON.parse(line);
  assert.equal(message.type, 'user');
  assert.equal(message.message.role, 'user');
  return message.message.content;
}

test('userMessageLine: an image travels as a base64 image block after the text', () => {
  const content = contentOf(userMessageLine('Look at this.', null, [{ mediaType: 'image/png', data: PNG }]));

  assert.deepEqual(content, [
    { type: 'text', text: 'Look at this.' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
  ]);
});

test('userMessageLine: several images keep their order, after the text and the screen', () => {
  const content = contentOf(userMessageLine('Compare.', '{"route":"/apps/1"}', [
    { mediaType: 'image/png', data: 'AAAA' },
    { mediaType: 'image/jpeg', data: 'BBBB' },
  ]));

  assert.deepEqual(content.map(block => block.type), ['text', 'text', 'image', 'image']);
  assert.match(content[1].text, /^What the user was looking at/);
  assert.deepEqual(content.slice(2).map(block => block.source.media_type), ['image/png', 'image/jpeg']);
});

test('userMessageLine: a message without images is what it always was', () => {
  assert.deepEqual(contentOf(userMessageLine('Hi')), [{ type: 'text', text: 'Hi' }]);
});

test('turnText: the user\'s words, then the line naming the files', () => {
  assert.equal(turnText(turn()), `Why is the list empty?\n${LINE}`);
});

test('turnText: a message of nothing but files is its line', () => {
  assert.equal(turnText(turn({ text: '' })), LINE);
});

test('turnText: a message without files is its text, also from a portal that names none', () => {
  assert.equal(turnText(turn({ attachmentsLine: null })), 'Why is the list empty?');
  assert.equal(turnText(turn({ attachmentsLine: undefined })), 'Why is the list empty?');
});

function poolWith(process) {
  return new ConversationPool({
    portal: { async postMessage() {}, async endTurn() { return { ended: true }; } },
    launch: () => process,
    log() {},
    status() {},
    onModel() {},
  });
}

function fakeProcess(sent) {
  return Object.assign(new EventEmitter(), { exited: false, send: (...args) => sent.push(args), kill() {} });
}

test('ConversationPool: a delivered turn reaches its process at once, with the line and the images the portal handed over', () => {
  const sent = [];
  const pool = poolWith(fakeProcess(sent));

  pool.deliver(turn({ screenContextJson: '{"route":"/apps/1"}' }));
  clearInterval(pool.idleTimer);

  assert.deepEqual(sent, [[`Why is the list empty?\n${LINE}`, '{"route":"/apps/1"}', [{ mediaType: 'image/png', data: PNG }]]]);
});

test('ConversationPool: a turn of a portal that hands over no images sends none', () => {
  const sent = [];
  const pool = poolWith(fakeProcess(sent));

  pool.deliver(turn({ images: undefined, attachmentsLine: undefined }));
  clearInterval(pool.idleTimer);

  assert.deepEqual(sent, [['Why is the list empty?', null, []]]);
});
