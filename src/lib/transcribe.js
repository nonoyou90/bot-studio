'use strict';
// A patient's voice note, read into text.
//
// One interface, two providers behind it: Whisper (OpenAI) and Deepgram, chosen
// by TRANSCRIBE_PROVIDER or by whichever key is set. Without a key nothing is
// called and the caller is told not_configured, so the bot answers honestly
// instead of pretending it heard something.
const WHISPER = 'https://api.openai.com/v1/audio/transcriptions';
const DEEPGRAM = 'https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&language=ar';

function config() {
  const wanted = String(process.env.TRANSCRIBE_PROVIDER || '').trim().toLowerCase();
  const deepgram = String(process.env.DEEPGRAM_API_KEY || '').trim();
  const openai = String(process.env.OPENAI_API_KEY || '').trim();
  const provider = wanted || (deepgram ? 'deepgram' : openai ? 'whisper' : '');
  if (provider === 'deepgram' && deepgram) return { provider: 'deepgram', label: 'Deepgram', ready: true, key: deepgram };
  if (provider === 'whisper' && openai) return { provider: 'whisper', label: 'Whisper', ready: true, key: openai };
  // A provider named without its key is not ready, and says which key it wants.
  return {
    provider: provider === 'deepgram' || provider === 'whisper' ? provider : '',
    label: provider === 'deepgram' ? 'Deepgram' : provider === 'whisper' ? 'Whisper' : '',
    ready: false,
    key: '',
  };
}

// audio: { buffer, mimeType, filename }. Nothing is sent without a key.
async function transcribe(audio, options) {
  const opts = options || {};
  const cfg = config();
  const buffer = audio && audio.buffer;
  if (!buffer || !buffer.length) return { ok: false, error: 'no_audio' };
  if (!cfg.ready) return { ok: false, error: 'not_configured', provider: cfg.provider };
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (!fetchImpl) return { ok: false, error: 'no_network' };
  const mime = String(audio.mimeType || 'audio/ogg');
  try {
    if (cfg.provider === 'whisper') {
      const form = new FormData();
      form.append('file', new Blob([buffer], { type: mime }), audio.filename || 'voice.ogg');
      form.append('model', process.env.WHISPER_MODEL || 'whisper-1');
      form.append('language', process.env.TRANSCRIBE_LANGUAGE || 'ar');
      const res = await fetchImpl(WHISPER, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + cfg.key },
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const reason = (data && data.error && (data.error.message || data.error)) || '';
        return { ok: false, error: String(reason || 'HTTP ' + res.status), http: res.status, provider: 'whisper' };
      }
      return { ok: true, text: String((data && data.text) || '').trim(), provider: 'whisper' };
    }
    const res = await fetchImpl(DEEPGRAM, {
      method: 'POST',
      headers: { Authorization: 'Token ' + cfg.key, 'Content-Type': mime },
      body: buffer,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = (data && (data.err_msg || data.error || (data.error && data.error.message))) || '';
      return { ok: false, error: String(reason || 'HTTP ' + res.status), http: res.status, provider: 'deepgram' };
    }
    const channel = (((data && data.results) || {}).channels || [])[0] || {};
    const best = (channel.alternatives || [])[0] || {};
    return { ok: true, text: String(best.transcript || '').trim(), provider: 'deepgram' };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), provider: cfg.provider };
  }
}

module.exports = { config, transcribe, WHISPER, DEEPGRAM };
