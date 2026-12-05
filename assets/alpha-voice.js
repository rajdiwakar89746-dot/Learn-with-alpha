/* Alpha Voice — free browser-native text-to-speech for Learn With Alpha.
   No API key, paid service, or external voice request is used.
   Usage: AlphaVoice.speak(answerText); AlphaVoice.stop();
*/
(() => {
  "use strict";

  const synth = window.speechSynthesis;
  let activeUtterance = null;
  let cachedVoices = [];

  function loadVoices() {
    if (!synth) return [];
    cachedVoices = synth.getVoices();
    return cachedVoices;
  }

  function chooseHindiVoice() {
    const voices = loadVoices();
    const hindi = voices.filter(v => /^hi([-_]|$)/i.test(v.lang));
    // Prefer a local Indian Hindi voice, then any Hindi voice, then Indian English.
    return hindi.find(v => v.localService && /india|hindi|heera|lekha/i.test(v.name))
      || hindi.find(v => v.localService)
      || hindi[0]
      || voices.find(v => /^en-IN$/i.test(v.lang))
      || voices.find(v => /^en-/i.test(v.lang))
      || null;
  }

  function speak(text, options = {}) {
    if (!synth) {
      return { ok: false, reason: "Speech synthesis is not supported in this browser." };
    }

    const cleanText = String(text || "").trim();
    if (!cleanText) return { ok: false, reason: "There is no text to speak." };

    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(cleanText);
    const voice = options.voice || chooseHindiVoice();

    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang || "hi-IN";
    } else {
      utterance.lang = options.lang || "hi-IN";
    }

    utterance.rate = Math.min(1.15, Math.max(0.8, Number(options.rate) || 0.96));
    utterance.pitch = Math.min(1.2, Math.max(0.85, Number(options.pitch) || 1));
    utterance.volume = Math.min(1, Math.max(0, Number(options.volume ?? 1)));

    activeUtterance = utterance;
    utterance.onend = () => {
      if (activeUtterance === utterance) activeUtterance = null;
      options.onEnd?.();
    };
    utterance.onerror = event => {
      if (activeUtterance === utterance) activeUtterance = null;
      options.onError?.(event);
    };

    synth.speak(utterance);
    return { ok: true, voice: voice ? voice.name : "Browser default", lang: utterance.lang };
  }

  function stop() {
    if (synth) synth.cancel();
    activeUtterance = null;
  }

  function pause() {
    if (synth && synth.speaking) synth.pause();
  }

  function resume() {
    if (synth && synth.paused) synth.resume();
  }

  function getVoices() {
    return loadVoices().map(v => ({ name: v.name, lang: v.lang, localService: v.localService }));
  }

  if (synth) {
    loadVoices();
    synth.onvoiceschanged = loadVoices;
  }

  window.AlphaVoice = Object.freeze({
    speak,
    stop,
    pause,
    resume,
    getVoices,
    isSupported: () => Boolean(synth)
  });
})();
