// Only add field defaults to capabilities advertised by the live catalog.
// The gateway's model-specific method, path and parameter metadata take precedence.
const string = description => ({ type: 'string', description });
const required = (type, description) => ({ type, description, required: true });
const field = (type, description) => ({ type, description });
const voice = required('string', 'Voice ID for the URL path. Supply voice_id in input or --voice-id.');
const text = required('string', 'Text to synthesize');
const prompt = string('Text description');
const content = required('array', 'Native text or media content items');
const integer = description => field('integer', description);
const duration = integer('Duration in seconds');
const images = field('array', 'Reference images');
const media = { prompt, duration, resolution: string('Output resolution') };
const magi = { ...media, generate_audio: field('boolean', 'Generate sound'), aspect_ratio: string('Video aspect ratio'), seed: integer('Random seed') };
const h3 = { content, duration, resolution: string('Output resolution'), ratio: string('Video aspect ratio') };

export function nativeOptions(type, route) {
  if (type.startsWith('elevenlabs-')) {
    const withVoice = route.includes('{voice_id}') ? { voice_id: voice } : {};
    const options = { modelField: 'model_id', noModel: true };
    if (type.endsWith('-ws')) return { ...options, websocket: true, parameters: withVoice };
    if (type.startsWith('elevenlabs-tts')) return { ...options, binary: !type.includes('timestamps'), parameters: { ...withVoice, text, voice_settings: field('object', 'Voice settings') } };
    if (type.startsWith('elevenlabs-voice-changer')) return { ...options, binary: true, multipart: true, fileField: 'audio', parameters: { ...withVoice, remove_background_noise: field('boolean', 'Reduce background noise') } };
    if (type.startsWith('elevenlabs-dialogue')) return { ...options, binary: !type.includes('timestamps'), parameters: { inputs: required('array', 'List of {text, voice_id} dialogue lines'), settings: field('object', 'Dialogue settings') } };
    if (type === 'elevenlabs-transcription') return { ...options, multipart: true, fileField: 'file', parameters: { language_code: string('Optional language code'), diarize: field('boolean', 'Identify speakers') } };
    if (type === 'elevenlabs-sound-effects') return { ...options, binary: true, parameters: { text, duration_seconds: field('number', 'Output duration in seconds') } };
    if (type.startsWith('elevenlabs-music')) return { ...options, binary: type !== 'elevenlabs-music-plan', parameters: { prompt, composition_plan: field('object', 'Composition plan'), music_length_ms: integer('Track length in milliseconds') } };
    if (type === 'elevenlabs-video-to-music') return { ...options, multipart: true, binary: true, fileField: 'videos[]', parameters: { description: string('Music direction'), add_sfx: field('boolean', 'Include sound effects'), separate_tracks: field('boolean', 'Return separate tracks') } };
  }
  if (type.startsWith('vidu-')) return { parameters: { ...media, images: type === 'vidu-text2video' ? images : required('array', 'Frame or reference images'), seed: integer('Random seed'), aspect_ratio: string('Video aspect ratio') } };
  if (type.startsWith('higgsfield-magi-2-')) {
    const params = type.endsWith('-image-to-video')
      ? { image_url: required('string', 'First frame URL'), end_image_url: string('Last frame URL') }
      : type.endsWith('-reference-to-video')
        ? { image_urls: images, audio_urls: field('array', 'Audio URLs'), video_urls: field('array', 'Video URLs') }
        : { prompt: required('string', 'Text description') };
    return { noModel: true, parameters: { ...magi, ...params } };
  }
  switch (type) {
    case 'dashscope-audio-websocket': return { websocket: true, parameters: {} };
    case 'volcengine-ark-audio-generate': return { parameters: { content, audio_config: field('object', 'Audio settings'), watermark: field('boolean', 'Enable watermark'), include: field('array', 'Additional result fields') } };
    case 'audio-transcription': return { multipart: true, fileField: 'file', parameters: { language: string('Input language'), response_format: string('Transcript format') } };
    case 'gemini-decisions': return { parameters: { input: required('string', 'Decision input'), questions: required('object', 'Named decision criteria') } };
    case 'dashscope.wan3.video': return { parameters: { input: required('object', 'Native generation input'), parameters: field('object', 'Generation settings') } };
    case 'minimax-h3-platform': return { parameters: { ...h3, extra: field('object', 'Additional generation options') } };
    case 'minimax-h3-native': return {
      nativeModel: 'MiniMax-H3',
      parameters: { ...h3, content: field('array', 'Native text or media content'), source_task_id: string('Source task for regeneration') }
    };
    case 'minimax-h3-generic-video': return { parameters: { ...media, images, seconds: duration, size: string('Video size') } };
    case 'kling-image-to-video': case 'kling-draft-to-video': return { noModel: true, parameters: { ...media } };
    default: return {};
  }
}

// An operation, especially a WS handshake or a stream, must never be chosen
// just because it happens to be first in a server's unordered endpoint list.
export function preferredNative(types) {
  const preferred = ['elevenlabs-tts', 'elevenlabs-dialogue', 'elevenlabs-transcription', 'elevenlabs-voice-changer',
    'elevenlabs-music', 'elevenlabs-sound-effects', 'elevenlabs-dialogue-ws', 'elevenlabs-transcription-ws',
    'dashscope-audio-websocket', 'higgsfield-magi-2-text-to-video', 'vidu-text2video'];
  return preferred.find(type => types.includes(type));
}

export function bindPath(route, model, input) {
  let path = route.replaceAll('{model}', encodeURIComponent(model));
  if (path.includes('{voice_id}')) {
    const id = input.voice_id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('A valid voice_id is required. Supply --voice-id ID or input.voice_id.');
    path = path.replaceAll('{voice_id}', encodeURIComponent(id));
  }
  if (/[{}]/.test(path)) throw new Error('Unresolved URL parameter. Check the native endpoint documentation.');
  return path;
}

export function validateNative(protocol, body) {
  const type = protocol.type;
  if (type.startsWith('elevenlabs-')) {
    if (protocol.parameters.voice_id) delete body.voice_id;
    if (protocol.parameters.text && !body.text.trim()) throw new Error('Text must not be blank.');
    if (protocol.parameters.inputs && (!body.inputs.length || body.inputs.some(line => !line?.text?.trim?.() || !line?.voice_id?.trim?.()))) throw new Error('Dialogue inputs require text and voice_id for each line.');
    if (type.startsWith('elevenlabs-music') && !body.prompt && !body.composition_plan) throw new Error('Provide prompt or composition_plan.');
  }
  if (type === 'higgsfield-magi-2-reference-to-video' && !['image_urls', 'audio_urls', 'video_urls'].some(k => body[k]?.length)) throw new Error('Provide a reference in image_urls, audio_urls or video_urls.');
  if (type.startsWith('higgsfield-magi-2-') && body.duration != null && (body.duration < 4 || body.duration > 30)) throw new Error('Magi-2 duration must be 4 to 30 seconds.');
  if (type === 'minimax-h3-native' && !body.content?.length && !body.source_task_id) throw new Error('Provide content or a source_task_id for the selected H3 operation.');
}
