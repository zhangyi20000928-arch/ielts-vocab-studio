/**
 * Cross-platform Audio Engine (Windows / Mac / iOS / Android / WeChat safe)
 * Tier 1: Local/CDN studio MP3 (Oxford UK word audio / UK example audio)
 * Tier 2: Youdao Dictionary MP3 stream (China-stable, UK type=1 / US type=2)
 * Tier 3: Web Speech API fallback (with voice-load guard)
 */

export const MEDIA_BASE = 'https://vlu082ox3t4g.meoo.fun';

class AudioEngine {
  constructor() {
    this.currentAudio = null;
    this.speakingId = null;
    this.listeners = new Set();
    this.accent = 'UK'; // 'UK' | 'US'
    this.preloadVoices();
  }

  setAccent(accent) {
    this.accent = accent === 'US' ? 'US' : 'UK';
  }

  onStateChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify(state, id, errorMsg = '') {
    this.speakingId = state === 'playing' ? id : null;
    this.listeners.forEach(fn => fn({ state, id, errorMsg }));
  }

  preloadVoices() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.onvoiceschanged = () => {
        window.speechSynthesis.getVoices();
      };
    }
  }

  stop() {
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
        this.currentAudio.src = '';
      } catch (_) {}
      this.currentAudio = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }
    if (this.speakingId) {
      this._notify('idle', this.speakingId);
    }
  }

  _playUrl(url, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.crossOrigin = 'anonymous';
      this.currentAudio = audio;

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { audio.pause(); } catch (_) {}
          reject(new Error('timeout'));
        }
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        audio.onended = null;
        audio.onerror = null;
        audio.oncanplaythrough = null;
      };

      audio.onended = () => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve();
        }
      };

      audio.onerror = () => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error('audio_error'));
        }
      };

      audio.src = url;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.then(() => {
          // Started playing successfully, wait for onended (clear short load timeout)
          clearTimeout(timer);
        }).catch(err => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(err);
          }
        });
      }
    });
  }

  _speakTTS(text) {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        return reject(new Error('no_tts'));
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        const targetLang = this.accent === 'US' ? 'en-US' : 'en-GB';
        utter.lang = targetLang;
        utter.rate = 0.94;

        const voices = window.speechSynthesis.getVoices() || [];
        const picked =
          voices.find(v => v.lang && v.lang.toLowerCase() === targetLang.toLowerCase()) ||
          voices.find(v => v.lang && v.lang.toLowerCase().startsWith('en'));
        if (picked) utter.voice = picked;

        utter.onend = () => resolve();
        utter.onerror = (e) => reject(e);
        window.speechSynthesis.speak(utter);
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Play word or sentence with 3-tier fallback
   * @param {Object} opts { id, text, studioPath }
   */
  async play({ id, text, studioPath = '' }) {
    this.stop();
    if (!text && !studioPath) return;

    this._notify('playing', id);

    const candidates = [];
    // Tier 1: Studio UK MP3 (use when accent is UK or for full example sentences)
    if (studioPath && (this.accent === 'UK' || text.includes(' '))) {
      const fullUrl = studioPath.startsWith('http')
        ? studioPath
        : `${MEDIA_BASE}/${studioPath.replace(/^\.?\//, '')}`;
      candidates.push(fullUrl);
    }

    // Tier 2: Youdao Dictionary Audio (very reliable in China across Windows/Mac/iOS/WeChat)
    if (text) {
      const type = this.accent === 'US' ? 2 : 1;
      candidates.push(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${type}`);
    }

    // If US accent was selected for word, still keep studio UK as fallback before TTS
    if (studioPath && this.accent === 'US' && !text.includes(' ')) {
      const fullUrl = studioPath.startsWith('http')
        ? studioPath
        : `${MEDIA_BASE}/${studioPath.replace(/^\.?\//, '')}`;
      candidates.push(fullUrl);
    }

    for (const url of candidates) {
      try {
        await this._playUrl(url);
        this._notify('idle', id);
        return;
      } catch (_) {
        // Try next candidate
      }
    }

    // Tier 3: Web Speech API
    if (text) {
      try {
        await this._speakTTS(text);
        this._notify('idle', id);
        return;
      } catch (_) {}
    }

    this._notify('error', id, '当前设备音频播放受限，请检查静音开关或网络');
  }
}

export const audioEngine = new AudioEngine();
