/**
 * ThreatSphere 3D - Web Audio API Tactical Sound Synthesizer
 * Zero external audio assets. Real-time procedural synthesis for cyber alerts,
 * projectile launches, impact shockwaves, and tactical UI feedback.
 */

export class SoundFX {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.droneOsc = null;
    this.droneGain = null;

    // Default sound is on, but the browser only allows audio after a user gesture.
    this.isMuted = this._readMuted();
    this.isInitialized = false;

    // Volume configuration
    this.masterVolume = 0.28;
    this.droneVolume = 0.035;
  }

  _readMuted() {
    try {
      return localStorage.getItem('threatsphere_muted') === 'true';
    } catch {
      return false;
    }
  }

  _writeMuted() {
    try {
      localStorage.setItem('threatsphere_muted', String(this.isMuted));
    } catch {
      // Storage may be disabled; the mute toggle still works for this session.
    }
  }

  /**
   * Initializes the AudioContext upon user gesture
   */
  initContext() {
    if (this.isInitialized && this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return;
    }

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.isMuted ? 0 : this.masterVolume, this.ctx.currentTime);
      this.masterGain.connect(this.ctx.destination);

      this.isInitialized = true;
      this._startAmbientDrone();
    } catch (err) {
      console.warn('ThreatSphere Web Audio init failed:', err);
    }
  }

  _startAmbientDrone() {
    if (!this.ctx || this.droneOsc) return;

    try {
      // Sub-bass 50Hz drone
      this.droneOsc = this.ctx.createOscillator();
      this.droneOsc.type = 'sine';
      this.droneOsc.frequency.setValueAtTime(48, this.ctx.currentTime);

      // Low-pass filter to make it a soft, non-intrusive command room hum
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(90, this.ctx.currentTime);

      this.droneGain = this.ctx.createGain();
      this.droneGain.gain.setValueAtTime(this.isMuted ? 0 : this.droneVolume, this.ctx.currentTime);

      this.droneOsc.connect(filter);
      filter.connect(this.droneGain);
      this.droneGain.connect(this.masterGain);

      this.droneOsc.start();
    } catch (e) {
      // Ignore background audio exceptions
    }
  }

  /**
   * Toggles mute state
   * @param {boolean} [forceState]
   * @returns {boolean} True if muted
   */
  toggleMute(forceState) {
    this.initContext();
    this.isMuted = forceState !== undefined ? forceState : !this.isMuted;
    this._writeMuted();

    if (this.masterGain && this.ctx) {
      const targetGain = this.isMuted ? 0 : this.masterVolume;
      this.masterGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.05);
    }

    if (this.droneGain && this.ctx) {
      const targetDrone = this.isMuted ? 0 : this.droneVolume;
      this.droneGain.gain.setTargetAtTime(targetDrone, this.ctx.currentTime, 0.05);
    }

    return this.isMuted;
  }

  /**
   * Synthesizes trajectory launch laser / energy burst
   */
  playLaunch() {
    if (this.isMuted || !this.ctx) return;
    this.initContext();

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    // Frequency sweep down
    osc.frequency.setValueAtTime(1100, t);
    osc.frequency.exponentialRampToValueAtTime(320, t + 0.12);

    // Filter to soften the sawtooth
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, t);
    filter.frequency.exponentialRampToValueAtTime(400, t + 0.12);

    // Amplitude envelope
    gain.gain.setValueAtTime(0.08, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    osc.start(t);
    osc.stop(t + 0.13);
  }

  /**
   * Dual-tone critical alarm chirp
   */
  playAlert() {
    if (this.isMuted || !this.ctx) return;
    this.initContext();

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.setValueAtTime(1760, t + 0.08);
    osc.frequency.setValueAtTime(880, t + 0.16);

    gain.gain.setValueAtTime(0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);

    osc.connect(gain);
    gain.connect(this.masterGain);

    osc.start(t);
    osc.stop(t + 0.25);
  }

  /**
   * Crisp UI click / digital pip
   */
  playClick() {
    if (this.isMuted || !this.ctx) return;
    this.initContext();

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(2200, t);
    osc.frequency.exponentialRampToValueAtTime(1400, t + 0.025);

    gain.gain.setValueAtTime(0.06, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.025);

    osc.connect(gain);
    gain.connect(this.masterGain);

    osc.start(t);
    osc.stop(t + 0.03);
  }
}
