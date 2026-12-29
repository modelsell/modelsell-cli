import path from 'node:path';
import { stat } from 'node:fs/promises';
import { localFile, mimes, object } from './input.js';
import { resolveProtocol } from './protocols.js';

const kinds = ['image', 'video', 'audio'];
const gptImage = model => /^gpt-image-2\.6(?:-|$)/.test(model);
const seedream = model => /seedream-5-5/.test(model);
const fileKey = pair => pair.slice(0, pair.indexOf('='));

function editingEndpoint(entry) {
  if (entry?.protocol_scope === 'key-groups' && (!entry.supported_endpoint_types.includes('openai-image-edit') ||
      entry.catalog_only?.includes('openai-image-edit'))) {
    throw new Error('Image editing is not listed for this key. Choose an authorized editing model.');
  }
  return 'openai-image-edit';
}

// Explicit --endpoint and project aliases take precedence. Only infer an image
// edit path from the model name on gateways without group-scoped discovery.
export function mediaEndpoint(model, entry, flags) {
  const types = entry?.supported_endpoint_types || [];
  const files = flags.file?.some(p => /^image(?:\[\])?=/.test(p));
  if (gptImage(model) && (files || flags['ref-image']?.length || flags.input?.some(p => p.startsWith('images=')))) return editingEndpoint(entry);
  if (files && types.includes('openai-image-edit')) return 'openai-image-edit';
  if (!kinds.some(k => flags['ref-' + k]?.length)) return;
  return ['seedance2-native-video', 'higgsfield-magi-2-reference-to-video', 'higgsfield-magi-2-image-to-video',
    'vidu-reference2video', 'vidu-img2video', 'openai-image-edit', 'gemini', 'openai-video']
    .find(type => types.includes(type));
}

function assertFree(target, ...fields) {
  for (const key of fields) if (target[key] !== undefined) throw new Error('Do not combine --ref-* with ' + key + '.');
}

function reference(kind, value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Empty --ref-' + kind + ' value.');
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    if (url.username || url.password) throw new Error('Reference URLs cannot contain credentials.');
    return { url: value };
  }
  if (/^asset:\/\/[^\s/]+$/.test(value)) return { asset: value };
  if (/^data:/i.test(value)) {
    const match = /^data:([\w.+-]+\/[\w.+-]+);base64,/i.exec(value);
    if (!match || !match[1].startsWith(kind + '/')) throw new Error('Expected a ' + kind + ' Base64 data URI.');
    return { mime: match[1], data: value.slice(match[0].length) };
  }
  if (value.includes('://')) throw new Error('Use a hosted HTTP(S) URL, supported asset:// ID or local media file.');
  const file = value.replace(/^@/, '');
  const mime = mimes[path.extname(file).toLowerCase()];
  if (!mime?.startsWith(kind + '/')) throw new Error('Expected a supported ' + kind + ' filename for --ref-' + kind + '.');
  return { file, mime };
}

function hosted(ref) {
  if (!ref.url) throw new Error('This protocol requires a hosted HTTP(S) URL. No local media was uploaded.');
  return ref.url;
}

async function bytes(ref, context) {
  if (ref.data !== undefined) return ref.data;
  if (!ref.file) throw new Error('Use a local file or a Base64 data URI for inlineData.');
  if (context.preview) return '@' + ref.file;
  return (await localFile(ref.file, context.cwd)).bytes.toString('base64');
}

async function uri(ref, context) {
  if (ref.url) return ref.url;
  if (ref.asset) {
    if (!context.seedance) throw new Error('asset:// is supported for Seedance references only.');
    return ref.asset;
  }
  if (context.preview && ref.file) return '@' + ref.file;
  const data = await bytes(ref, context);
  if (context.seedance) {
    const audio = ref.mime.startsWith('audio/');
    const size = Buffer.byteLength(data, 'base64');
    if (audio ? size > 15_000_000 : size >= 30_000_000) throw new Error('Seedance reference exceeds the image or audio size limit.');
    context.encodedSize += data.length;
    if (context.encodedSize > 64 * 1024 * 1024) throw new Error('Seedance request exceeds 64 MiB.');
  }
  return 'data:' + ref.mime + ';base64,' + data;
}

async function edit(body, refs, flags, context, protocol) {
  const fields = (flags.file || []).map(fileKey);
  const uploads = fields.filter(k => k === 'image' || k === 'image[]');
  if ((body.mask || fields.includes('mask')) && (body.markup || fields.includes('markup'))) throw new Error('mask and markup cannot be combined.');
  if (refs.length) {
    assertFree(body, 'image', 'images');
    if (uploads.length) throw new Error('Use either --ref-image or --file image= for the base images.');
    if (refs.length > 16) throw new Error('Image editing accepts up to 16 images.');
    if (refs.every(r => r.file) && !body.mask && !body.markup) {
      const name = refs.length > 1 ? 'image[]' : 'image';
      flags.file = [...(flags.file || []), ...refs.map(ref => name + '=' + ref.file)];
    } else {
      body.images = [];
      for (const ref of refs) body.images.push({ image_url: await uri(ref, context) });
    }
  }
  if (body.images !== undefined) {
    if (flags.multipart || flags.file?.length || body.image !== undefined) throw new Error('JSON images cannot be combined with multipart files or image.');
    if (!Array.isArray(body.images) || !body.images.length || body.images.length > 16) throw new Error('Provide 1–16 image references.');
    for (const item of [...body.images, body.mask, body.markup].filter(v => v !== undefined)) {
      if (!object(item) || ['file_id','image_url'].filter(k => Object.hasOwn(item, k)).length !== 1 ||
          !(item.image_url ?? item.file_id)?.trim?.()) throw new Error('Each image reference needs exactly one image_url or file_id.');
      if (item.image_url?.length > 20971520) throw new Error('image_url is too long. Use multipart files.');
    }
    protocol.multipart = false;
  } else {
    const files = (flags.file || []).filter(pair => /^image(?:\[\])?=/.test(pair));
    if (!files.length) throw new Error('Image editing requires --file image=PATH, --ref-image or JSON images.');
    if (files.length > 16) throw new Error('Image editing accepts up to 16 images.');
    if (context.gpt) {
      for (const pair of flags.file) {
        const key = fileKey(pair);
        if (!['image','image[]','mask','markup'].includes(key)) continue;
        const file = pair.slice(key.length + 1);
        if (!(key.startsWith('image') ? /\.(?:png|jpe?g|webp)$/i : /\.png$/i).test(file)) throw new Error('Use PNG/JPEG/WebP images and PNG masks or markup.');
        if (!context.preview && (await stat(path.resolve(context.cwd, file))).size >= 50_000_000) throw new Error('Each edit image must be smaller than 50 MB.');
      }
    }
  }
  // Both JSON references and repeated image[] fields fulfill the requirement.
  delete protocol.fileField;
}

async function geminiParts(body, refs, context) {
  if (refs.length) {
    assertFree(body, 'contents');
    const parts = body.prompt !== undefined ? [{ text: body.prompt }] : [];
    delete body.prompt;
    for (const ref of refs) parts.push({ inlineData: { mimeType: ref.mime, data: await bytes(ref, context) } });
    body.contents = [{ role: 'user', parts }];
    return;
  }
  // An ordinary CLI @file inside inlineData must not acquire a data: prefix.
  // In MCP, JSON is never interpreted as a request to read local files.
  if (context.mcp || context.preview || !Array.isArray(body.contents)) return;
  for (const content of body.contents) {
    if (!Array.isArray(content?.parts)) continue;
    for (const part of content.parts) {
      const inline = part?.inlineData;
      if (typeof inline?.data === 'string' && /^@[^@]/.test(inline.data)) {
        const file = await localFile(inline.data.slice(1), context.cwd);
        inline.data = file.bytes.toString('base64');
        inline.mimeType ??= file.mime;
      }
    }
  }
}

export async function prepareMedia(protocol, model, body, flags, { cwd, entry, mcp, endpoints = {}, selected }) {
  // Only after reading --input-file can we distinguish a generation from an edit.
  if (gptImage(model) && body.images !== undefined && protocol.type !== 'openai-image-edit' && !flags.path) {
    if (selected || flags.endpoint) throw new Error('JSON images require the openai-image-edit endpoint.');
    const editProtocol = resolveProtocol(model, entry, endpoints, editingEndpoint(entry));
    for (const key of Object.keys(protocol)) delete protocol[key];
    Object.assign(protocol, editProtocol);
  }
  const type = protocol.type;
  const refs = {};
  for (const kind of kinds) {
    refs[kind] = (flags['ref-' + kind] || []).map(v => reference(kind, v));
    if (refs[kind].length && entry?.input_modalities?.length && !entry.input_modalities.includes(kind)) {
      throw new Error('The selected model does not advertise ' + kind + ' inputs.');
    }
  }
  const all = kinds.flatMap(kind => refs[kind]);
  const context = { cwd, mcp, preview: flags['dry-run'], gpt: gptImage(model), seedance: type === 'seedance2-native-video' || /seedance/i.test(model), encodedSize: 0 };
  if (type === 'suno-proxy' && model === 'suno_upload' && all.length) {
    if (all.length !== 1 || !refs.audio.length || flags.file?.length || flags.multipart) throw new Error('Provide one hosted audio URL for Suno upload.');
    assertFree(body, 'file');
    body.file = hosted(refs.audio[0]);
    return body;
  }
  const gemini = type === 'gemini' || (type === 'gemini-image-generation' && protocol.path.includes(':generateContent'));
  const magi = type === 'higgsfield-magi-2-reference-to-video';
  const mixed = gemini || magi || type === 'seedance2-native-video' || (type === 'openai-video' && context.seedance);
  if (!mixed && (refs.video.length || refs.audio.length)) throw new Error('This endpoint does not accept --ref-video or --ref-audio.');
  if (type === 'openai-image-edit') {
    await edit(body, refs.image, flags, context, protocol);
    return body;
  }
  if (type === 'image-generation' && seedream(model) && body.layer_decomposition && !refs.image.length && !body.image) {
    throw new Error('Layer decomposition requires a single image.');
  }
  if (all.length && (flags.file?.length || flags.multipart)) throw new Error('Do not combine JSON media references with multipart input.');
  if (gemini) {
    await geminiParts(body, all, context);
    return body;
  }
  if (!all.length) return body;
  if (context.seedance) {
    if (refs.video.some(ref => !ref.url && !ref.asset)) {
      throw new Error('Seedance reference video requires a hosted URL or asset:// ID. No local video was uploaded.');
    }
    const limits = /seedance-2-0(?:-|$)/i.test(model) ? [9,3,3] : /seedance-2-5(?:-|$)/i.test(model) ? [30,10,10] : null;
    if (limits) for (const [i, kind] of kinds.entries()) {
      if (refs[kind].length > limits[i]) throw new Error('This Seedance model accepts at most ' + limits[i] + ' ' + kind + ' references.');
    }
  }
  if (type === 'seedance2-native-video' || type === 'volcengine.ark.3d') {
    assertFree(body, 'content');
    body.content = body.prompt === undefined ? [] : [{ type: 'text', text: body.prompt }];
    delete body.prompt;
    const ark3d = type === 'volcengine.ark.3d';
    for (const kind of kinds) for (const ref of refs[kind]) {
      const key = kind + '_url';
      const url = ark3d ? hosted(ref) : await uri(ref, context);
      body.content.push({ type: key, [key]: { url }, ...(ark3d ? {} : { role: 'reference_' + kind }) });
    }
  } else if (magi) {
    for (const kind of kinds) if (refs[kind].length) {
      const key = kind + '_urls';
      assertFree(body, key);
      body[key] = refs[kind].map(hosted);
    }
  } else if (type === 'higgsfield-magi-2-image-to-video' || type === 'tencent.tokenhub.3d') {
    assertFree(body, 'image_url', 'end_image_url');
    if (refs.image.length > (type === 'tencent.tokenhub.3d' ? 1 : 2)) throw new Error('Too many images for this endpoint.');
    body.image_url = hosted(refs.image[0]);
    if (refs.image[1]) body.end_image_url = hosted(refs.image[1]);
  } else if (type === 'image-generation' || ['openai-video','videos','vidu-reference2video','vidu-img2video'].includes(type)) {
    assertFree(body, 'image', 'images');
    if (type === 'image-generation' && context.gpt) throw new Error('Use an authorized openai-image-edit endpoint for GPT Image references.');
    if (type === 'image-generation' && refs.image.length > (seedream(model) && !body.layer_decomposition ? 10 : 1)) throw new Error('Too many image references for this model.');
    if (refs.image.length) {
      const images = [];
      for (const ref of refs.image) images.push(await uri(ref, context));
      if (type === 'image-generation') body.image = images.length === 1 ? images[0] : images;
      else body.images = images;
    }
    if (context.seedance && (refs.video.length || refs.audio.length)) {
      body.metadata ??= {};
      if (!object(body.metadata)) throw new Error('metadata must be an object.');
      for (const kind of ['video','audio']) if (refs[kind].length) {
        const key = kind + '_url';
        assertFree(body.metadata, key, 'content');
        body.metadata[key] = [];
        for (const ref of refs[kind]) body.metadata[key].push(await uri(ref, context));
      }
    }
  } else throw new Error('No reference shortcut for this endpoint. Check the model schema and use native input.');
  if (context.seedance && Buffer.byteLength(JSON.stringify(body)) > 64 * 1024 * 1024) throw new Error('Seedance request exceeds 64 MiB.');
  return body;
}
