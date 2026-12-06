import { createLogger } from './logger.js';

const defaultLogger = createLogger('media-source');

export function createSilentClockSource({ getDuration = () => 0 } = {}) {
  let currentTime = 0;
  let playing = false;

  const readDuration = () => {
    const dur = Number(getDuration());
    return Number.isFinite(dur) && dur > 0 ? dur : 0;
  };

  return {
    kind: 'silent',
    async play() {
      playing = true;
    },
    pause() {
      playing = false;
    },
    seek(sec) {
      const dur = readDuration();
      const safe = Number.isFinite(sec) ? sec : 0;
      currentTime = Math.max(0, Math.min(dur, safe));
    },
    advance(dtSec) {
      if (!playing) return currentTime;
      const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
      const dur = readDuration();
      currentTime = Math.min(dur, currentTime + safeDt);
      return currentTime;
    },
    getCurrentTime() {
      return currentTime;
    },
    getDuration() {
      return readDuration();
    },
    setVolume() {
      // No-op for silent clock source
    },
    isEnded() {
      const dur = readDuration();
      return dur > 0 && currentTime >= dur;
    },
    hasExternalClock() {
      return false;
    },
    dispose() {
      playing = false;
      currentTime = 0;
    }
  };
}

export function createHtmlAudioSource({
  audioEl,
  logger = defaultLogger,
  onMetadataLoaded,
  onFrameReady,
  onError
} = {}) {
  let audioUrl = null;
  let filename = '';
  let loaded = false;

  const revokeCurrentUrl = () => {
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
      audioUrl = null;
    }
  };

  const resetAudioElement = () => {
    audioEl.pause();
    audioEl.onloadedmetadata = null;
    audioEl.onloadeddata = null;
    audioEl.onseeked = null;
    audioEl.onerror = null;
    audioEl.removeAttribute('src');
    if (typeof audioEl.load === 'function') {
      audioEl.load();
    }
  };

  const checkHasVideo = () => Boolean(
    loaded &&
    Number(audioEl.videoWidth) > 0 &&
    Number(audioEl.videoHeight) > 0
  );

  return {
    kind: 'audio',
    loadFile(file, volume = 0.8, isMuted = false) {
      logger.enter('loadAudioFile', { name: file.name, size: file.size, type: file.type });
      revokeCurrentUrl();
      const nextUrl = URL.createObjectURL(file);
      audioUrl = nextUrl;
      filename = file.name;
      loaded = true;

      audioEl.onloadedmetadata = () => {
        if (audioUrl !== nextUrl) return;
        const duration = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : 0;
        const hasVideo = checkHasVideo();
        logger.success('loadAudioFile', { name: file.name, duration, hasVideo });
        if (typeof onMetadataLoaded === 'function') {
          onMetadataLoaded({ filename: file.name, duration, hasVideo });
        }
      };

      audioEl.onloadeddata = () => {
        if (audioUrl !== nextUrl) return;
        if (typeof onFrameReady === 'function') {
          onFrameReady();
        }
      };

      audioEl.onseeked = () => {
        if (audioUrl !== nextUrl) return;
        if (typeof onFrameReady === 'function') {
          onFrameReady();
        }
      };

      audioEl.onerror = () => {
        if (audioUrl !== nextUrl) return;
        const mediaErr = audioEl.error;
        const err = new Error(
          mediaErr ? `MediaError code ${mediaErr.code}${mediaErr.message ? `: ${mediaErr.message}` : ''}` : 'Audio load error'
        );
        revokeCurrentUrl();
        loaded = false;
        filename = '';
        resetAudioElement();
        logger.failure('loadAudioFile', err, { name: file.name });
        if (typeof onError === 'function') {
          onError('load', err);
        }
      };

      audioEl.src = nextUrl;
      this.setVolume(volume, isMuted);
    },
    clear() {
      logger.enter('clearAudioFile', { name: filename });
      revokeCurrentUrl();
      loaded = false;
      filename = '';
      resetAudioElement();
      logger.success('clearAudioFile');
    },
    hasFile() {
      return loaded;
    },
    hasVideo() {
      return checkHasVideo();
    },
    getMediaElement() {
      return audioEl;
    },
    getFilename() {
      return filename;
    },
    async play() {
      if (!loaded) return;
      try {
        await audioEl.play();
      } catch (err) {
        logger.failure('playAudio', err, { name: filename, currentTime: audioEl.currentTime });
        if (typeof onError === 'function') {
          onError('play', err);
        }
        throw err;
      }
    },
    pause() {
      audioEl.pause();
    },
    seek(sec) {
      if (!loaded) return;
      const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
      const maxDur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : safe;
      audioEl.currentTime = Math.min(safe, maxDur);
    },
    getCurrentTime() {
      return Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
    },
    getDuration() {
      return loaded && Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : 0;
    },
    setVolume(volume, isMuted) {
      const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.8));
      audioEl.volume = isMuted ? 0 : clamped;
      audioEl.muted = Boolean(isMuted);
    },
    isEnded() {
      return Boolean(audioEl.ended);
    },
    hasExternalClock() {
      return loaded;
    },
    dispose() {
      this.clear();
    }
  };
}
