import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { runAPI } from '../src/api-cli.js';
import { callTool } from '../src/api/mcp.js';
import { downloadOutputs } from '../src/api/tasks.js';
import { prepareRequest, resolveProtocol } from '../src/api/protocols.js';
import { completedSunoResults } from '../src/api/suno.js';

const gpt = 'gpt-image-2.6-flare', dream = 'dola-seedream-5-5-261028', dance = 'doubao-seedance-2-5-260628';
const id = 'hy-3d-3.6';
const data = [
  { model_name: gpt, category: 'image', supported_endpoint_types: ['image-generation', 'openai'] },
  { model_name: dream, category: 'image', supported_endpoint_types: ['image-generation'] },
  { model_name: dance, category: 'video', supported_endpoint_types: ['openai-video','seedance2-native-video'] },
  { model_name: 'gem', supported_endpoint_types: ['gemini'] },
  { model_name: 'magi-2', supported_endpoint_types: ['higgsfield-magi-2-text-to-video','higgsfield-magi-2-reference-to-video'],
    supported_endpoints: { 'higgsfield-magi-2-reference-to-video': { path: '/sand/magi-2/reference-to-video', method: 'POST' } } },
  { model_name: id, category: '3d', supported_endpoint_types: ['tencent.tokenhub.3d'] },
  { model_name: 'suno_upload', input_modalities: ['audio'], supported_endpoint_types: ['suno-proxy'],
    supported_endpoints: { 'suno-proxy': { path: '/api/suno/uploads/audio', method: 'POST' } } },
  ...['suno_stem_all','suno_music','suno_cover'].map(model_name => ({ model_name, supported_endpoint_types: ['suno-proxy'],
    supported_endpoints: { 'suno-proxy': { method: 'POST', path: '/api/suno/generate', config: {
      fetch_path: '/api/suno/feed?task_id={task_id}', ...(model_name === 'suno_stem_all' ? { task: 'gen_stem', stem_task: 'twelve', mv: 'chirp-auk' } : {})
    } } } }))
];

async function fixture(t, handler = () => ({ ok: true }), hints) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'modelsell-media-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, MODELSELL_CONFIG_DIR: path.join(cwd, 'settings'), MODELSELL_API_KEY: 'test-only', MODELSELL_BASE_URL: 'https://mock.invalid' };
  const calls = [];
  const fetch = async (url, init) => {
    if (url.pathname === '/api/pricing') return Response.json({ data });
    if (url.pathname === '/v1/models') return Response.json({ data: data.map(m => ({ id: m.model_name })), agent_catalog: hints });
    const request = { url, method: init.method, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body };
    calls.push(request);
    return Response.json(handler(request), { headers: { 'x-oneapi-request-id': 'r-' + calls.length } });
  };
  async function run(args, input = '') {
    let text = '';
    const code = await runAPI([...args, '--json'], env, { cwd, quiet: true, fetch, stdin: Readable.from([input]), stdout: { write: s => text += s } });
    return { code, ...JSON.parse(text) };
  }
  const tool = args => callTool('modelsell_run_model', args, { runAPI, env, cwd, fetch });
  return { cwd, run, calls, tool };
}

test('Seedream references support native arrays, repeated local files, URLs and read-free previews', async t => {
  const { cwd, run, calls } = await fixture(t);
  const args = ['run',dream,'--ref-image','input.png','--ref-image','https://example.com/photo.jpeg','-p','edit'];
  const preview = await run([...args,'--dry-run']);
  assert.deepEqual(preview.body.image, ['@input.png','https://example.com/photo.jpeg']);
  assert.equal(calls.length, 0);
  await writeFile(path.join(cwd,'input.png'), 'abc');
  assert.equal((await run(args)).code, 0);
  assert.deepEqual(calls[0].body.image, ['data:image/png;base64,YWJj','https://example.com/photo.jpeg']);
  const images = ['https://example.org/1.jpg','https://example.org/2.png'];
  assert.deepEqual((await run(['run',dream,'-i','image='+JSON.stringify(images),'--dry-run'])).body.image, images);
  assert.equal((await run([...args,'--layer-decomposition','true'])).code, 1);
  assert.equal((await run([...args,'-i','image=x'])).code, 1);
  assert.equal((await run(['run',dream,'--ref-audio','voice.wav'])).code, 1);
  assert.equal((await run(['run',dream,'-i','image='+JSON.stringify(Array(11).fill(images[0]))])).code, 1);
  assert.equal(calls.length, 1);
});

test('GPT Image edits choose JSON or multipart and preserve authorization boundaries', async t => {
  const { cwd, run, calls, tool } = await fixture(t);
  const images = [{ image_url: 'https://example.org/base.png' }, { file_id: 'file-2' }];
  const json = JSON.stringify({ images, prompt: 'edit' });
  const preview = await run(['run',gpt,'--input-file','-','--dry-run'], json);
  assert.equal(preview.path, '/v1/images/edits');
  assert.equal(preview.multipart, false);
  assert.deepEqual(preview.body.images, images);
  assert.equal((await run(['run',gpt,'--endpoint','image-generation','--input-file','-'], json)).code, 1);
  assert.equal((await run(['run',gpt,'--endpoint','openai-image-edit','-i','images=[]'])).code, 1);
  const fields = ['image[]=base.png','image[]=detail.jpg'];
  const files = await run(['run',gpt,'--ref-image','base.png','--ref-image','detail.jpg','--dry-run']);
  assert.deepEqual(files.files, fields);
  assert.equal(files.multipart, true);
  assert.equal((await run(['run',gpt,'--file',fields[0],'--file','mask=m.png','--file','markup=g.png'])).code, 1);
  for (const name of ['base.png','detail.jpg']) await writeFile(path.join(cwd,name),name);
  assert.equal((await run(['run',gpt,'--file',fields[0],'--file',fields[1]])).code, 0);
  assert.equal((await tool({ model: gpt, files: { 'image[]': ['base.png','detail.jpg'] } })).isError, false);
  for (const call of calls) assert.deepEqual(call.body.getAll('image[]').map(f => f.name), ['base.png','detail.jpg']);
  assert.equal(calls.length, 2);
  const scoped = await fixture(t, undefined, { [gpt]: { endpoints:['image-generation'], rates:[] } });
  assert.equal((await scoped.run(['run',gpt,'--input-file','-'],json)).code, 1);
  assert.equal((await scoped.run(['run',gpt,'--ref-image','https://example.org/base.png'])).code, 1);
  assert.equal(scoped.calls.length, 0);
});

test('Gemini inlineData encodes raw bytes and MCP only opens explicit file references', async t => {
  const { cwd, run, tool, calls } = await fixture(t);
  await writeFile(path.join(cwd,'sample.png'),'xyz');
  const contents = [{ parts: [{ inlineData: { data: '@sample.png', mimeType: 'image/png' } }] }];
  assert.equal((await run(['run','gem','-i','contents='+JSON.stringify(contents)])).code, 0);
  assert.equal((await tool({ model: 'gem', ref_image: ['sample.png'] })).isError, false);
  assert.equal((await tool({ model: 'gem', input: { contents } })).isError, false);
  assert.deepEqual(calls.map(c => c.body.contents[0].parts[0].inlineData.data), ['eHl6','eHl6','@sample.png']);
  assert.equal((await run(['run','gem','--ref-image','missing.webp','--dry-run'])).code, 0);
});

test('Seedance maps mixed references and rejects local video without uploading any media', async t => {
  const { run, calls } = await fixture(t);
  const refs = ['--ref-image','https://a.example.org/i.png','--ref-video','asset://abc','--ref-audio','track.mp3'];
  const result = await run(['run',dance,...refs,'-p','demo','--dry-run']);
  assert.deepEqual(result.body.content, [
    { type:'text', text:'demo' },
    { type:'image_url', image_url:{ url:'https://a.example.org/i.png' }, role:'reference_image' },
    { type:'video_url', video_url:{ url:'asset://abc' }, role:'reference_video' },
    { type:'audio_url', audio_url:{ url:'@track.mp3' }, role:'reference_audio' }
  ]);
  const generic = await run(['run',dance,...refs,'--endpoint','openai-video','--dry-run']);
  assert.deepEqual(generic.body.metadata.video_url,['asset://abc']);
  assert.match((await run(['run',dance,'--ref-image','missing.png','--ref-video','local.mp4'])).error.message,/hosted URL/);
  assert.match((await run(['run',dance,'--ref-video','data:video/mp4;base64,YWJj'])).error.message,/hosted URL/);
  const magi = await run(['run','magi-2','--ref-video','https://cdn.example.org/v.mp4','--dry-run']);
  assert.equal(magi.path,'/sand/magi-2/reference-to-video');
  assert.deepEqual(magi.body.video_urls,['https://cdn.example.org/v.mp4']);
  assert.equal(calls.length, 0);
});

test('TokenHub 3D forwards model and public id in automatic, show and wait POST queries', async t => {
  const { run, calls } = await fixture(t, ({url}) => url.pathname.endsWith('/submit') ? {id:'public'} :
    { id:'public', status:'completed', output:{ model_url:'https://cdn.example.org/file.glb' } });
  const submitted = await run(['run',id,'-p','chair','--poll-interval','0.001']);
  assert.equal(submitted.status,'completed');
  assert.equal(submitted.request_id,'r-1');
  assert.equal(submitted.query_request_id,'r-2');
  assert.equal((await run(['show','public'])).query_request_id,'r-3');
  const resumed = await run(['wait','public']);
  assert.deepEqual(resumed.outputs,['https://cdn.example.org/file.glb']);
  assert.equal(resumed.request_id,'r-1');
  assert.equal(resumed.query_request_id,'r-4');
  assert.equal(calls.length,4);
  for (const call of calls.slice(1)) {
    assert.equal(call.url.pathname, '/v1/api/3d/query');
    assert.equal(call.method,'POST');
    assert.deepEqual(call.body, { model:id, id:'public' });
  }
});

test('Suno binds stem operations and polls every song, preserving partial successes', async t => {
  let poll = 0;
  const { run, calls } = await fixture(t, ({url,method}) => {
    if (method === 'POST') return { code:200, data:[{task_id:'one',status:1},{task_id:'two',status:1}] };
    if (url.searchParams.get('task_id') === 'one') return { code:200, data:{task_id:'one',status:3,audio_url:'https://example.org/one.mp3'} };
    return { code:200, data:{ task_id:'two',state:++poll === 1 ? '0' : '2',msg:'failed' } };
  });
  const args = ['run','suno_stem_all','--continue-clip-id','clip_demo'];
  assert.equal((await run([...args,'-i','stem_task=two'])).code,1);
  assert.equal((await run(['run','suno_cover'])).code,1);
  const submitted = await run([...args,'--no-wait']);
  assert.deepEqual(submitted.task_ids,['one','two']);
  assert.equal(calls[0].url.pathname,'/api/suno/generate');
  assert.deepEqual(calls[0].body,{task:'gen_stem',stem_task:'twelve',mv:'chirp-auk',continue_clip_id:'clip_demo'});
  const result = await run(['wait',submitted.task_id,'--poll-interval','0.001']);
  assert.equal(result.status,'partial');
  assert.deepEqual(result.outputs,['https://example.org/one.mp3']);
  assert.equal(result.response.data[1].msg,'failed');
  assert.deepEqual(calls.slice(1).map(c=>c.url.search),['?task_id=one','?task_id=two','?task_id=two']);
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
});

test('Suno proxy distinguishes per-song generation, old group prompts and all failures', async t => {
  const { run, calls } = await fixture(t, ({ method }) => method === 'POST' ? {code:200,data:'a,b'} : {code:200,data:{status:2,msg:'rejected'}});
  const result = await run(['run','suno_music','-p','test','--poll-interval','0.001']);
  assert.deepEqual(calls[0].body,{prompt:'test'});
  assert.equal(result.code,1);
  assert.match(result.error.message,/rejected/);
  const proto = resolveProtocol('suno_music',{supported_endpoint_types:['suno-proxy'], supported_endpoints:{'suno-proxy':{path:'/suno/submit/music'}}},{});
  assert.equal(proto.fetch_path,'/suno/fetch/{task_id}');
  assert.deepEqual(prepareRequest(proto,'suno_music',{prompt:'test'}).body,{gpt_description_prompt:'test'});
});

test('Suno validates operation inputs before upload and filters unfinished streams from results', async t => {
  const { run, calls } = await fixture(t);
  const url = 'https://example.org/test.mp3';
  const preview = await run(['run', 'suno_upload', '--ref-audio', url, '--dry-run']);
  assert.deepEqual(preview.body, { file: url });
  assert.equal((await run(['run', 'suno_upload', '--ref-audio', 'local.mp3'])).code, 1);
  assert.equal((await run(['run', 'suno_upload', '-i', 'file=@local.mp3'])).code, 1);
  assert.equal(calls.length, 0);
  const prepare = (model, operation, input) => {
    const entry = { supported_endpoint_types: ['suno-proxy'], supported_endpoints: { 'suno-proxy': { path: '/api/suno/' + operation } } };
    return prepareRequest(resolveProtocol(model, entry, {}), model, input).body;
  };
  assert.throws(() => prepare('suno_midi', 'midi', {}), /task_id or clip_id/);
  assert.deepEqual(prepare('suno_timing', 'timing', { clip_id: 'clip_1' }), { clip_id: 'clip_1' });
  assert.throws(() => prepare('suno_speed', 'speed', { task_id: 't', speed_multiplier: 0 }), /positive/);
  assert.throws(() => prepare('suno_crop', 'crop', { task_id: 't', crop_start_s: 5, crop_end_s: 4 }), /crop_end_s/);
  assert.throws(() => prepare('suno_add_vocals', 'generate', { overpainting_clip_id: 'id', prompt: 'lyrics' }), /overpainting_end_s/);
  assert.equal(prepare('suno_music', 'generate', { custom_mode: 1 }).custom_mode, true);
  const done = { task_id: 'a', status: 3, data: [{ audio_url: url }] };
  const pending = { task_id: 'b', status: 1, audio_url: 'https://example.org/preview' };
  assert.deepEqual(completedSunoResults({ data: [done, pending] }), [done]);
  assert.deepEqual(completedSunoResults({ data: pending }), []);
});

test('downloads preserve GIF, SVG, ElevenLabs audio and alignment sidecar', async t => {
  const { cwd } = await fixture(t);
  const b64 = s => Buffer.from(s).toString('base64');
  const files = await downloadOutputs({}, { data: [
    { b64_json:b64('GIF89a') }, { b64_json:b64('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>') },
    { audio_base64:b64('ID3demo'), alignment:{ characters:['A'] } }
  ] }, 'results', cwd);
  assert.deepEqual(files.map(f=>path.basename(f)), ['output-1.gif','output-2.svg','output-3.mp3','output-3.alignment.json']);
  assert.deepEqual(JSON.parse(await readFile(files.at(-1),'utf8')), {alignment:{characters:['A']}});
});
