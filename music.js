(() => {
  const toggle = document.getElementById('music-toggle');
  const volume = document.getElementById('music-volume');
  const level = document.getElementById('music-level');
  const status = document.getElementById('music-status');
  const storageKey = 'gravity-lab-music';
  const defaultVolume = 30;
  let enabled = false;
  let context, gain, source, bufferPromise, stopTimer;
  let playbackRequest = 0;

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.enabled === true) enabled = true;
    if (Number.isFinite(saved?.volume) && saved.volume >= 0 && saved.volume <= 100) {
      volume.value = saved.volume;
    }
  } catch {
    volume.value = defaultVolume;
  }

  function saveSettings() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ enabled, volume: Number(volume.value) }));
    } catch {
      // Audio remains usable when storage is unavailable.
    }
  }

  function updateControls() {
    toggle.setAttribute('aria-pressed', String(enabled));
    level.textContent = volume.value + ' %';
  }

  function fadeTo(target, duration) {
    const now = context.currentTime;
    const parameter = gain.gain;
    if (typeof parameter.cancelAndHoldAtTime === 'function') {
      parameter.cancelAndHoldAtTime(now);
    } else {
      const current = parameter.value;
      parameter.cancelScheduledValues(now);
      parameter.setValueAtTime(current, now);
    }
    parameter.linearRampToValueAtTime(target, now + duration);
  }

  function renderAmbientLoop() {
    const duration = 32;
    const sampleRate = 24000;
    const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const studio = new OfflineContext(2, duration * sampleRate, sampleRate);
    const chords = [[45, 52, 60, 64, 71], [41, 48, 57, 60, 67],
      [48, 55, 59, 64, 74], [43, 50, 57, 62, 69]];
    const master = studio.createGain();
    master.gain.value = 0.85;
    master.connect(studio.destination);

    chords.forEach((notes, chordIndex) => {
      const chord = studio.createGain();
      const center = chordIndex * 8 + 4;
      const envelope = Float32Array.from({length:257}, (_, i) => {
        const time = duration * i / 256;
        const distance = Math.abs(time - center);
        const aroundLoop = Math.min(distance, duration - distance);
        return aroundLoop < 8 ? (1 + Math.cos(Math.PI * aroundLoop / 8)) / 2 : 0;
      });
      chord.gain.setValueCurveAtTime(envelope, 0, duration);
      chord.connect(master);

      notes.forEach((note, index) => {
        const frequency = 440 * 2**((note - 69) / 12);
        for (const [ratio, strength] of [[1, 1], [2.002, 0.16], [3, 0.045]]) {
          const tone = studio.createOscillator();
          // Use whole cycles per loop so the ends meet at the same phase.
          tone.frequency.value = Math.round(frequency * ratio * duration) / duration;
          const voice = studio.createGain();
          voice.gain.value = (index === 0 ? 0.10 : 0.047) * strength;
          tone.connect(voice);
          if (studio.createStereoPanner) {
            const pan = studio.createStereoPanner();
            pan.pan.value = [0, -0.52, 0.52, -0.32, 0.32][index];
            voice.connect(pan).connect(chord);
          } else {
            voice.connect(chord);
          }
          tone.start(0);
          tone.stop(duration);
        }
      });
    });
    return studio.startRendering();
  }

  const effects = {
    collision: {level: 0.8},
    escape: {level: 0.65}
  };
  let activeEffect;

  function loadEffect(name, effect) {
    effect.buffer ??= fetch('./' + name + '.mp3')
      .then(response => {
        if (!response.ok) throw new Error('Could not load sound effect');
        return response.arrayBuffer();
      })
      .then(data => context.decodeAudioData(data))
      .catch(() => {
        effect.buffer = undefined;
        return null;
      });
    return effect.buffer;
  }

  document.addEventListener('gravity-sound', async ({detail: name}) => {
    if (!enabled || context?.state !== 'running' || activeEffect) return;
    const effect = effects[name];
    const request = playbackRequest;
    const buffer = await loadEffect(name, effect);
    if (!buffer || !enabled || request !== playbackRequest || activeEffect) return;

    const clip = context.createBufferSource();
    const effectGain = context.createGain();
    clip.buffer = buffer;
    effectGain.gain.value = effect.level * Number(volume.value) / 100;
    clip.connect(effectGain).connect(context.destination);
    activeEffect = clip;
    clip.onended = () => {
      if (activeEffect === clip) activeEffect = undefined;
      clip.disconnect();
      effectGain.disconnect();
    };
    clip.start();
  });

  async function startMusic() {
    const request = ++playbackRequest;
    status.hidden = true;
    try {
      if (!context) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        context = new AudioContextClass();
        gain = context.createGain();
        gain.gain.value = 0;
        gain.connect(context.destination);
      }
      if (context.state !== 'running') await context.resume();
      if (!enabled || request !== playbackRequest) return;

      clearTimeout(stopTimer);
      for (const [name, effect] of Object.entries(effects)) void loadEffect(name, effect);
      if (!source) {
        bufferPromise ??= renderAmbientLoop().catch(error => {
          bufferPromise = undefined;
          throw error;
        });
        const buffer = await bufferPromise;
        if (!enabled || request !== playbackRequest) return;

        source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(gain);
        source.start();
      }
      fadeTo(Number(volume.value) / 100, 0.7);
    } catch {
      if (request !== playbackRequest) return;
      status.textContent = 'Kunne ikke spille bakgrunnslyden. Trykk på høyttaleren for å prøve igjen.';
      status.hidden = false;
      enabled = false;
      updateControls();
    }
  }

  toggle.addEventListener('click', () => {
    enabled = !enabled;
    saveSettings();
    updateControls();
    if (enabled) {
      void startMusic();
      return;
    }

    ++playbackRequest;
    status.hidden = true;
    activeEffect?.stop();
    activeEffect = undefined;
    if (!source) return;
    fadeTo(0, 0.45);
    stopTimer = setTimeout(() => {
      source.stop();
      source.disconnect();
      source = undefined;
    }, 500);
  });

  volume.addEventListener('input', () => {
    updateControls();
    saveSettings();
    if (enabled && source) fadeTo(Number(volume.value) / 100, 0.1);
  });

  document.getElementById('play').addEventListener('click', () => {
    if (enabled && (!source || context.state !== 'running')) void startMusic();
  });

  updateControls();
})();
