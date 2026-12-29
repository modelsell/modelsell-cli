#!/usr/bin/env node
// Offline shape check only. It never calls the gateway or uploads inputs.
import { readFile } from 'node:fs/promises';
import { bindPath } from '../src/api/native.js';
import { resolveProtocol, prepareRequest } from '../src/api/protocols.js';
import { taskURL } from '../src/api/tasks.js';
import { apiURL } from '../src/api/client.js';

if (!process.argv[2]) throw new Error('Supply a JSON snapshot of GET /api/pricing.');
const { data, supported_endpoint: endpoints = {} } = JSON.parse(await readFile(process.argv[2], 'utf8'));
if (!Array.isArray(data) || !data.length) throw new Error('Empty or invalid catalog.');
const counts = { models: data.length, http: 0, websocket: 0, explicit: 0, missingSchema: 0, failed: 0 };
const samples = { string: 'test', array: [{ text: 'hello', voice_id: 'voice1' }], integer: 1, number: 1, boolean: false, object: {} };

function check(model, selected) {
  const id = model.model_name;
  const protocol = resolveProtocol(id, model, endpoints, selected);
  if (protocol.websocket) {
    const route = bindPath(protocol.path, id, { voice_id: 'voice1' });
    apiURL('https://example.org', route);
    if (!selected) counts.websocket++;
    return;
  }
  if (!Object.keys(protocol.parameters || {}).length) counts.missingSchema++;
  const body = {};
  for (const [key, param] of Object.entries(protocol.parameters || {})) {
    if (param.required) body[key] = structuredClone(param.enum?.[0] ?? samples[param.type]);
  }
  if (protocol.path.includes('{voice_id}')) body.voice_id ??= 'voice1';
  if (protocol.type.endsWith('-reference-to-video')) body.image_urls = ['https://example.org/input.jpg'];
  if (protocol.type.startsWith('elevenlabs-music')) body.prompt = 'music';
  if (protocol.type === 'minimax-h3-native') body.content = [{ type: 'text', text: 'test' }];
  if (id === 'suno_upload') body.file = 'https://example.org/test.mp3';
  if (['suno_timing', 'suno_midi'].includes(id)) body.task_id = 'task';
  const { route } = prepareRequest(protocol, id, body, false);
  if (/[{}]/.test(route)) throw new Error('Unresolved URL placeholder');
  apiURL('https://example.org', route);
  if (protocol.fetch_path) apiURL('https://example.org', taskURL(protocol.fetch_path, 'task'));
  if (!selected) counts.http++;
}
for (const model of data) {
  for (const selected of [undefined, ...(model.supported_endpoint_types || [])]) {
    try {
      check(model, selected);
      if (selected) counts.explicit++;
    } catch (error) {
      counts.failed++;
      console.error(model.model_name, selected || 'default', error.message);
    }
  }
}
console.log(JSON.stringify(counts));
if (counts.failed) process.exitCode = 1;
