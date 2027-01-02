import assert from 'node:assert/strict';
import test from 'node:test';
import { filterModels } from '../src/api/model-filter.js';

const image = {
  id: 'Artist/Pro', description: 'Studio painter', category: 'image',
  input_modalities: ['text', 'image'], output_modalities: ['image'],
  supported_endpoint_types: ['image-generation', 'image-edit'], capabilities: ['edit'],
  protocol_scope: 'key-groups', catalog_only: ['image-edit']
};
const video = {
  id: 'Director', category: 'video', input_modalities: ['image'], output_modalities: ['video', 'audio'],
  supported_endpoint_types: ['openai-video'], capabilities: ['image-to-video']
};
const rows = [image, video, { id: 'minimal' }];
const discovery = { publicDiscovery: true };

test('search is case-insensitive across ID, description and category, while type matches exact metadata', () => {
  for (const query of ['IST/pr', 'PAINT', 'ImAgE']) {
    assert.deepEqual(filterModels(rows, query), { models: [image], total: 1 });
  }
  for (const type of ['video', 'openai-video', 'audio']) {
    assert.deepEqual(filterModels(rows, undefined, { type }).models, [video]);
  }
  assert.equal(filterModels(rows, '', { type: '' }).total, rows.length);
  assert.equal(filterModels(rows, '', { type: 'Video' }).total, 0);
  assert.equal(filterModels(rows, '', { type: 'openai' }).total, 0);
});

test('filters intersect on the same row, preserve scope and never use unrelated metadata', () => {
  const filters = { modality: 'image', capability: 'edit', endpoint: 'image-edit', type: 'image' };
  const before = structuredClone(rows);
  const match = filterModels(rows, 'studio', filters, discovery);
  assert.deepEqual(match, { models: [image], total: 1 });
  assert.deepEqual(rows, before);
  for (const override of [{ capability: 'Edit' }, { modality: 'audio' }, { endpoint: 'openai-video' }, { type: 'video' }]) {
    assert.equal(filterModels(rows, '', { ...filters, ...override }).total, 0);
  }
  assert.equal(filterModels(rows, 'director', filters).total, 0);
  assert.equal(filterModels(rows, '', { modality: 'video' }).total, 0);
  assert.equal(filterModels([video], '', { capability: 'edit' }).total, 0);
  assert.equal(filterModels([{ id: 'x', supported_endpoint_types: 'openai-video' }], '', { endpoint: 'openai' }).total, 0);
  for (const key of ['modality', 'capability', 'endpoint']) {
    assert.throws(() => filterModels(rows, '', { [key]: '' }), /non-empty/);
  }
});

test('public discovery defaults to 20, regular models stays unlimited and limit follows filtering', () => {
  const many = Array.from({ length: 210 }, (_, i) => ({ id: String(i), category: i % 2 ? 'text' : 'audio' }));
  const text = many.filter(m => m.category === 'text');
  assert.deepEqual(filterModels(many), { models: many, total: 210 });
  assert.deepEqual(filterModels(many, '', { type: 'text' }, discovery), { models: text.slice(0, 20), total: 105 });
  for (const limit of ['1', 100]) {
    assert.deepEqual(filterModels(many, '', { type: 'text', limit }), { models: text.slice(0, Number(limit)), total: 105 });
  }
  for (const limit of [0, 101, -1, 3.5, '', '1e1', '0x10', '2x', true, null]) {
    assert.throws(() => filterModels(many, '', { limit }, discovery), /--limit/);
  }
});
