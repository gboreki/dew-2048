/**
 * Subtle procedural Web Audio API soundscape for organic dewdrop merges.
 * Uses zero external assets; safely lazy-initializes AudioContext on user gesture.
 */

const PENTATONIC_HZ = [
  261.63, // 2  - C4
  293.66, // 4  - D4
  329.63, // 8  - E4
  392.0,  // 16 - G4
  440.0,  // 32 - A4
  523.25, // 64 - C5
  587.33, // 128 - D5
  659.25, // 256 - E5
  783.99, // 512 - G5
  880.0,  // 1024 - A5
  1046.5, // 2048 - C6
];

class DewSoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;

  setEnabled(on: boolean) {
    this.enabled = on;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playSlide() {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(115, now + 0.065);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.025, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  playMerge(toValue: number, staggerIndex = 0) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const tier = Math.max(0, Math.min(PENTATONIC_HZ.length - 1, Math.round(Math.log2(toValue)) - 1));
    const baseFreq = PENTATONIC_HZ[tier];
    const start = ctx.currentTime + staggerIndex * 0.032;

    // Water-drop resonant pitch-rise plop + soft warm harmonic
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const gain = ctx.createGain();
    const overtoneGain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq * 0.78, start);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.06, start + 0.055);
    osc.frequency.exponentialRampToValueAtTime(baseFreq, start + 0.22);

    overtone.type = 'triangle';
    overtone.frequency.setValueAtTime(baseFreq * 2, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(0.09, start + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);

    overtoneGain.gain.setValueAtTime(0.0001, start);
    overtoneGain.gain.linearRampToValueAtTime(0.022, start + 0.014);
    overtoneGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);

    osc.connect(gain);
    overtone.connect(overtoneGain);
    gain.connect(ctx.destination);
    overtoneGain.connect(ctx.destination);

    osc.start(start);
    overtone.start(start);
    osc.stop(start + 0.3);
    overtone.stop(start + 0.16);
  }

  playWin() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const start = ctx.currentTime + idx * 0.09;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.08, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.58);
    });
  }
}

export const dewSound = new DewSoundEngine();
