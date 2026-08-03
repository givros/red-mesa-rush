import type { EventBus } from '../core/EventBus';
import type { VehicleState } from '../types/contracts';

type EngineVoice = {
  low: OscillatorNode;
  high: OscillatorNode;
  filter: BiquadFilterNode;
  gain: GainNode;
};

/** Entirely synthesized, event-driven rally audio. No downloaded samples. */
export class AudioManager {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private ambience: GainNode | null = null;
  private surfaceGain: GainNode | null = null;
  private surfaceFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private readonly engines = new Map<string, EngineVoice>();
  private volume = 0.72;
  private unlocked = false;
  private paused = false;
  private readonly unsubscribe: Array<() => void> = [];

  constructor(events: EventBus) {
    this.unsubscribe.push(
      events.on('checkpoint', () => this.checkpoint()),
      events.on('impact', ({ force }) => this.impact(force)),
      events.on('landing', ({ force }) => this.landing(force)),
      events.on('raceStart', () => this.startHorn()),
      events.on('raceFinish', () => this.finishSting()),
      events.on('uiConfirm', () => this.uiConfirm()),
      events.on('pause', ({ paused }) => this.setPaused(paused)),
    );
  }

  async unlock(vehicles: readonly VehicleState[]): Promise<void> {
    if (!this.context) this.createGraph(vehicles);
    if (!this.context) return;
    if (this.context.state !== 'running') await this.context.resume();
    this.unlocked = true;
  }

  setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(this.volume, this.context.currentTime, 0.03);
    }
  }

  update(vehicles: readonly VehicleState[], dt: number): void {
    if (!this.context || !this.unlocked) return;
    const now = this.context.currentTime;
    const player = vehicles.find((vehicle) => vehicle.isPlayer);
    for (const vehicle of vehicles) {
      const voice = this.engines.get(vehicle.id);
      if (!voice) continue;
      const distance = !player || vehicle.isPlayer ? 0 : vehicle.position.distanceTo(player.position);
      const audible = vehicle.isPlayer ? 0.25 : 0.055 / (1 + distance * 0.015);
      const load = Math.min(1, Math.abs(vehicle.forwardSpeed) / Math.max(1, vehicle.speedKph / 3.6));
      const baseFrequency = 34 + vehicle.rpm * 0.018;
      voice.low.frequency.setTargetAtTime(baseFrequency, now, 0.035);
      voice.high.frequency.setTargetAtTime(baseFrequency * (2.02 + load * 0.08), now, 0.03);
      voice.filter.frequency.setTargetAtTime(380 + vehicle.rpm * 0.18, now, 0.05);
      voice.gain.gain.setTargetAtTime(this.paused ? 0.01 : audible * (0.72 + load * 0.28), now, 0.05);
    }

    if (!player || !this.surfaceGain || !this.surfaceFilter || !this.windGain) return;
    const speed = Math.min(1, player.speedKph / 155);
    const wheelSlip = player.wheelStates.reduce((sum, wheel) => sum + Math.abs(wheel.lateralSlip), 0) * 0.25;
    const surfaceVolume = {
      gravel: 0.12,
      sand: 0.075,
      mud: 0.14,
      rock: 0.18,
      water: 0.22,
    }[player.currentSurface];
    const surfaceFrequency = {
      gravel: 1850,
      sand: 740,
      mud: 430,
      rock: 2800,
      water: 980,
    }[player.currentSurface];
    this.surfaceGain.gain.setTargetAtTime(this.paused ? 0 : surfaceVolume * speed * (0.55 + wheelSlip), now, 0.06);
    this.surfaceFilter.frequency.setTargetAtTime(surfaceFrequency, now, 0.08);
    this.windGain.gain.setTargetAtTime(this.paused ? 0 : 0.025 + speed * speed * 0.12, now, Math.max(0.02, dt * 3));
  }

  splash(intensity: number): void {
    this.noiseBurst(0.22, 700, Math.min(0.24, intensity * 0.1));
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  dispose(): void {
    for (const off of this.unsubscribe) off();
    this.engines.clear();
    void this.context?.close();
    this.context = null;
  }

  private createGraph(vehicles: readonly VehicleState[]): void {
    this.context = new AudioContext();
    const context = this.context;
    this.master = context.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(context.destination);

    this.ambience = context.createGain();
    this.ambience.gain.value = 0.72;
    this.ambience.connect(this.master);

    for (const vehicle of vehicles) {
      const low = context.createOscillator();
      const high = context.createOscillator();
      const filter = context.createBiquadFilter();
      const gain = context.createGain();
      low.type = vehicle.isPlayer ? 'sawtooth' : 'triangle';
      high.type = 'square';
      high.detune.value = vehicle.isPlayer ? 7 : vehicle.id.length * 3;
      filter.type = 'lowpass';
      filter.Q.value = 3.5;
      gain.gain.value = 0;
      low.connect(filter);
      high.connect(filter);
      filter.connect(gain).connect(this.master);
      low.start();
      high.start();
      this.engines.set(vehicle.id, { low, high, filter, gain });
    }

    const noiseBuffer = this.makeNoiseBuffer(2);
    const surface = context.createBufferSource();
    this.surfaceFilter = context.createBiquadFilter();
    this.surfaceGain = context.createGain();
    surface.buffer = noiseBuffer;
    surface.loop = true;
    this.surfaceFilter.type = 'bandpass';
    this.surfaceFilter.Q.value = 1.2;
    this.surfaceGain.gain.value = 0;
    surface.connect(this.surfaceFilter).connect(this.surfaceGain).connect(this.master);
    surface.start();

    const wind = context.createBufferSource();
    const windFilter = context.createBiquadFilter();
    this.windGain = context.createGain();
    wind.buffer = noiseBuffer;
    wind.loop = true;
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 620;
    this.windGain.gain.value = 0;
    wind.connect(windFilter).connect(this.windGain).connect(this.ambience);
    wind.start();
  }

  private checkpoint(): void {
    this.tone(660, 990, 0.24, 0.12, 'square');
  }

  private impact(force: number): void {
    this.noiseBurst(0.12, 180, Math.min(0.28, force * 0.018));
    this.tone(74, 42, 0.2, Math.min(0.19, force * 0.012), 'triangle');
  }

  private landing(force: number): void {
    this.noiseBurst(0.09, 250, Math.min(0.2, force * 0.014));
  }

  private startHorn(): void {
    this.tone(196, 196, 0.38, 0.15, 'sawtooth');
    window.setTimeout(() => this.tone(262, 330, 0.52, 0.18, 'sawtooth'), 260);
  }

  private finishSting(): void {
    this.tone(392, 784, 0.8, 0.16, 'triangle');
    window.setTimeout(() => this.tone(523, 1046, 0.72, 0.13, 'triangle'), 140);
  }

  private uiConfirm(): void {
    this.tone(520, 760, 0.08, 0.06, 'sine');
  }

  private tone(start: number, end: number, duration: number, volume: number, type: OscillatorType): void {
    const context = this.context;
    const master = this.master;
    if (!context || !master || !this.unlocked) return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const now = context.currentTime;
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(start, now);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, end), now + duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    oscillator.connect(gain).connect(master);
    oscillator.start(now);
    oscillator.stop(now + duration + 0.02);
  }

  private noiseBurst(duration: number, frequency: number, volume: number): void {
    const context = this.context;
    const master = this.master;
    if (!context || !master || !this.unlocked) return;
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    const now = context.currentTime;
    source.buffer = this.makeNoiseBuffer(duration + 0.02);
    filter.type = 'lowpass';
    filter.frequency.value = frequency;
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    source.connect(filter).connect(gain).connect(master);
    source.start(now);
    source.stop(now + duration + 0.02);
  }

  private makeNoiseBuffer(seconds: number): AudioBuffer {
    const context = this.context;
    if (!context) throw new Error('Audio context not initialized.');
    const length = Math.max(1, Math.floor(context.sampleRate * seconds));
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    let state = 0x4d455341;
    for (let index = 0; index < length; index += 1) {
      state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) >>> 0;
      data[index] = ((state & 0xffff) / 32768 - 1) * 0.72;
    }
    return buffer;
  }
}
