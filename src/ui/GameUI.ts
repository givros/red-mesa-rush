import type { GamePhase, QualityPreset, RaceResult, SurfaceType, TrackSectionId, VehicleState } from '../types/contracts';

export interface UiCallbacks {
  start: () => void;
  pause: () => void;
  resume: () => void;
  restart: () => void;
  title: () => void;
  quality: (preset: QualityPreset) => void;
  motion: (value: number) => void;
  volume: (value: number) => void;
}

export interface HudSnapshot {
  phase: GamePhase;
  phaseTime: number;
  raceTime: number;
  countdown: number;
  player: VehicleState;
  vehicles: readonly VehicleState[];
  checkpoint: number;
  checkpointCount: number;
  racePosition: number;
  splitTime: number | null;
  gapToNearest: number;
  section: TrackSectionId;
  routeLength: number;
  recoverable: boolean;
}

const SECTION_LABELS: Record<TrackSectionId, string> = {
  plateau: 'PLATEAU START', descent: 'GRAVEL DESCENT', switchbacks: 'CANYON SWITCHBACKS',
  'rock-split': 'ROCK CRAWL SPLIT', river: 'FLASH RIVER', floodplain: 'MUD FLOODPLAIN',
  'sand-wash': 'SAND WASH', quarry: 'ABANDONED QUARRY', ridge: 'FINAL RIDGE', outpost: 'FINISH OUTPOST',
};

const SURFACE_LABELS: Record<SurfaceType, string> = {
  gravel: 'HARD GRAVEL', sand: 'LOOSE SAND', mud: 'WET MUD', rock: 'EXPOSED ROCK', water: 'SHALLOW WATER',
};

const CORNERS: Record<TrackSectionId, [string, string, string]> = {
  plateau: ['↑', 'OPEN STRAIGHT', '180 m'], descent: ['↘', 'FAST RIGHT', '120 m'],
  switchbacks: ['↙', 'HAIRPIN LEFT', '70 m'], 'rock-split': ['⑂', 'ROUTE SPLIT', '90 m'],
  river: ['↓', 'WATER CROSSING', '60 m'], floodplain: ['↗', 'MUD RIGHT', '100 m'],
  'sand-wash': ['⇈', 'JUMP', '140 m'], quarry: ['↩', 'QUARRY HAIRPIN', '80 m'],
  ridge: ['↗', 'CREST RIGHT', '110 m'], outpost: ['⚑', 'FINISH', '—'],
};

export class GameUI {
  private readonly hud = element<HTMLElement>('hud');
  private readonly titleScreen = element<HTMLElement>('title-screen');
  private readonly settingsScreen = element<HTMLElement>('settings-screen');
  private readonly pauseScreen = element<HTMLElement>('pause-screen');
  private readonly resultsScreen = element<HTMLElement>('results-screen');
  private readonly countdown = element<HTMLElement>('countdown');
  private readonly eventBanner = element<HTMLElement>('event-banner');
  private readonly wrongWay = element<HTMLElement>('wrong-way');
  private readonly recovery = element<HTMLElement>('recovery-prompt');
  private readonly flash = element<HTMLElement>('flash-overlay');
  private readonly letterbox = element<HTMLElement>('letterbox');
  private readonly speed = element<HTMLElement>('speed-value');
  private readonly gear = element<HTMLElement>('gear-value');
  private readonly surface = element<HTMLElement>('surface-value');
  private readonly raceTime = element<HTMLElement>('race-time');
  private readonly position = element<HTMLElement>('position-value');
  private readonly checkpoint = element<HTMLElement>('checkpoint-value');
  private readonly checkpointTotal = element<HTMLElement>('checkpoint-total');
  private readonly split = element<HTMLElement>('split-chip');
  private readonly gap = element<HTMLElement>('gap-chip');
  private readonly section = element<HTMLElement>('section-value');
  private readonly corner = element<HTMLElement>('corner-preview');
  private readonly distanceLeft = element<HTMLElement>('distance-left');
  private readonly routeMarkers = [
    element<HTMLElement>('route-player'), element<HTMLElement>('route-rival-1'),
    element<HTMLElement>('route-rival-2'), element<HTMLElement>('route-rival-3'),
  ];
  private readonly cleanup: Array<() => void> = [];
  private eventTimeout = 0;
  private phase: GamePhase = 'title';
  private lastSplitMarkup = '';
  private lastGapMarkup = '';
  private lastCornerMarkup = '';

  constructor(callbacks: UiCallbacks) {
    this.listen('start-button', 'click', () => callbacks.start());
    this.listen('pause-button', 'click', () => callbacks.pause());
    this.listen('resume-button', 'click', () => callbacks.resume());
    this.listen('restart-pause-button', 'click', () => callbacks.restart());
    this.listen('restart-results-button', 'click', () => callbacks.restart());
    this.listen('title-button', 'click', () => callbacks.title());
    this.listen('settings-button', 'click', () => this.openSettings());
    this.listen('settings-pause-button', 'click', () => this.openSettings());
    this.listen('settings-close', 'click', () => this.closeSettings());
    const quality = element<HTMLSelectElement>('quality-select');
    const motion = element<HTMLInputElement>('motion-slider');
    const volume = element<HTMLInputElement>('volume-slider');
    quality.addEventListener('change', () => callbacks.quality(quality.value as QualityPreset));
    motion.addEventListener('input', () => callbacks.motion(Number(motion.value) / 100));
    volume.addEventListener('input', () => callbacks.volume(Number(volume.value) / 100));
  }

  setPhase(phase: GamePhase): void {
    this.phase = phase;
    this.titleScreen.classList.toggle('is-hidden', phase !== 'title');
    this.hud.classList.toggle('is-hidden', phase === 'title' || phase === 'finished');
    this.pauseScreen.classList.toggle('is-hidden', phase !== 'paused');
    this.resultsScreen.classList.toggle('is-hidden', phase !== 'finished');
    this.letterbox.classList.toggle('is-active', phase === 'intro' || phase === 'countdown' || phase === 'finished');
    if (phase !== 'paused') this.settingsScreen.classList.add('is-hidden');
  }

  setCinematic(active: boolean): void {
    this.letterbox.classList.toggle('is-active', active);
  }

  update(snapshot: HudSnapshot): void {
    const player = snapshot.player;
    setText(this.speed, Math.round(player.speedKph).toString().padStart(3, '0'));
    setText(this.gear, player.gear === 0 ? 'R' : String(player.gear));
    setText(this.surface, SURFACE_LABELS[player.currentSurface]);
    this.surface.className = `surface-badge surface-${player.currentSurface}`;
    setText(this.raceTime, formatTime(snapshot.raceTime));
    setText(this.position, String(snapshot.racePosition));
    setText(this.checkpoint, String(Math.min(snapshot.checkpoint + 1, snapshot.checkpointCount)).padStart(2, '0'));
    setText(this.checkpointTotal, String(snapshot.checkpointCount).padStart(2, '0'));
    const splitMarkup = `SPLIT <b>${snapshot.splitTime === null ? '—' : formatDelta(snapshot.splitTime)}</b>`;
    if (splitMarkup !== this.lastSplitMarkup) {
      this.split.innerHTML = splitMarkup;
      this.lastSplitMarkup = splitMarkup;
    }
    const gapMarkup = `GAP <b>${snapshot.gapToNearest === 0 ? '—' : `${Math.abs(snapshot.gapToNearest).toFixed(1)}s`}</b>`;
    if (gapMarkup !== this.lastGapMarkup) {
      this.gap.innerHTML = gapMarkup;
      this.lastGapMarkup = gapMarkup;
    }
    setText(this.section, SECTION_LABELS[snapshot.section]);
    const [arrow, label, distance] = CORNERS[snapshot.section];
    const cornerMarkup = `<span class="corner-arrow">${arrow}</span><b>${label}</b><small>${distance}</small>`;
    if (cornerMarkup !== this.lastCornerMarkup) {
      this.corner.innerHTML = cornerMarkup;
      this.lastCornerMarkup = cornerMarkup;
    }
    setText(this.distanceLeft, `${Math.max(0, (snapshot.routeLength - player.routeDistance) / 1000).toFixed(1)} KM`);
    this.wrongWay.classList.toggle('is-active', player.wrongWay);
    this.recovery.classList.toggle('is-active', snapshot.recoverable);

    snapshot.vehicles.slice(0, 4).forEach((vehicle, index) => {
      this.routeMarkers[index]?.style.setProperty('--progress', `${Math.min(100, Math.max(0, vehicle.routeProgress * 100))}%`);
    });

    if (snapshot.phase === 'countdown') {
      const value = snapshot.countdown <= 0 ? 'GO!' : String(Math.ceil(snapshot.countdown));
      this.countdown.textContent = value;
      this.countdown.classList.add('is-active');
      this.countdown.setAttribute('aria-hidden', 'false');
    } else {
      this.countdown.classList.remove('is-active');
      this.countdown.setAttribute('aria-hidden', 'true');
    }
  }

  showEvent(message: string, duration = 1100): void {
    window.clearTimeout(this.eventTimeout);
    this.eventBanner.textContent = message;
    this.eventBanner.classList.add('is-active');
    this.eventBanner.setAttribute('aria-hidden', 'false');
    this.eventTimeout = window.setTimeout(() => {
      this.eventBanner.classList.remove('is-active');
      this.eventBanner.setAttribute('aria-hidden', 'true');
    }, duration);
  }

  impactFlash(): void {
    this.flash.classList.add('is-active');
    requestAnimationFrame(() => this.flash.classList.remove('is-active'));
  }

  showResults(results: readonly RaceResult[], bestTime: number | null, bestSplit: number | null): void {
    const player = results.find((result) => result.vehicleId === 'player') ?? results[0];
    if (!player) return;
    element<HTMLElement>('results-place').textContent = ordinal(player.placement);
    element<HTMLElement>('results-title').textContent = player.placement === 1 ? 'CANYON CROWNED' : player.placement === 2 ? 'DUST RUNNER-UP' : 'LINE TO BEAT';
    element<HTMLElement>('results-time').textContent = formatTime(player.time);
    element<HTMLElement>('best-time').textContent = bestTime === null ? '—' : formatTime(bestTime);
    element<HTMLElement>('best-split').textContent = bestSplit === null ? '—' : formatDelta(bestSplit);
    element<HTMLElement>('crash-count').textContent = String(player.crashCount);
    element<HTMLElement>('clean-driving').textContent = player.cleanDriving ? 'CLEAN' : 'WILD';
    const colors = ['#d8ff45', '#ff7151', '#70e7e5', '#f3bd67'];
    element<HTMLElement>('results-list').innerHTML = results.map((result, index) => `
      <div class="result-row ${result.vehicleId === 'player' ? 'is-player' : ''}">
        <b>${result.placement}</b><span><i class="result-swatch" style="background:${colors[index]}"></i> ${result.name}</span>
        <small>${result.cleanDriving ? 'CLEAN RUN' : `${result.crashCount} IMPACT${result.crashCount === 1 ? '' : 'S'}`}</small><b>${formatTime(result.time)}</b>
      </div>`).join('');
  }

  dispose(): void {
    for (const off of this.cleanup) off();
    window.clearTimeout(this.eventTimeout);
  }

  private openSettings(): void {
    this.settingsScreen.classList.remove('is-hidden');
    this.pauseScreen.classList.add('is-hidden');
  }

  private closeSettings(): void {
    this.settingsScreen.classList.add('is-hidden');
    if (this.phase === 'paused') this.pauseScreen.classList.remove('is-hidden');
  }

  private listen(id: string, type: string, listener: EventListener): void {
    const target = element<HTMLElement>(id);
    target.addEventListener(type, listener);
    this.cleanup.push(() => target.removeEventListener(type, listener));
  }
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const remainder = safe - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${remainder.toFixed(3).padStart(6, '0')}`;
}

function formatDelta(seconds: number): string {
  const sign = seconds > 0 ? '+' : seconds < 0 ? '−' : '';
  return `${sign}${Math.abs(seconds).toFixed(3)}`;
}

function ordinal(value: number): string {
  return value === 1 ? '1ST' : value === 2 ? '2ND' : value === 3 ? '3RD' : `${value}TH`;
}

function setText(target: HTMLElement, value: string): void {
  if (target.textContent !== value) target.textContent = value;
}

function element<T extends HTMLElement>(id: string): T {
  const result = document.getElementById(id);
  if (!result) throw new Error(`Missing UI element #${id}`);
  return result as T;
}
