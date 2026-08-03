import * as THREE from 'three';
import { AIController, AIRacer, AGGRESSIVE_PERSONALITY, CLEAN_PERSONALITY, ERRATIC_PERSONALITY } from '../ai';
import { AudioManager } from '../audio/AudioManager';
import { ChaseCamera, type CameraMode } from '../camera/ChaseCamera';
import { EventBus } from '../core/EventBus';
import { FrameMonitor } from '../core/FrameMonitor';
import { GameLoop } from '../core/GameLoop';
import { InputManager } from '../core/InputManager';
import { QualityManager } from '../core/QualityManager';
import { createRenderer, getRendererResolution, resizeRenderer } from '../core/Renderer';
import { VehicleEffects } from '../fx/VehicleEffects';
import { createNPRLightingRig, NPRPipeline, type NPRLightingRig } from '../rendering';
import { RaceManager, type RaceEvent } from '../race';
import { DebugTerrainSampler } from '../testing/DebugTerrainSampler';
import type {
  ControlIntent,
  GameDiagnostics,
  GamePhase,
  QualityPreset,
  RallyDebugApi,
  SurfaceType,
  TrackSectionId,
  VehicleState,
} from '../types/contracts';
import { GameUI } from '../ui/GameUI';
import {
  AGGRESSIVE_VEHICLE_DEFINITION,
  CLEAN_VEHICLE_DEFINITION,
  ERRATIC_VEHICLE_DEFINITION,
  createPlayerVehicle,
  resolveVehicleCollisions,
  type ObstacleCollider,
  type Vehicle,
  type VehicleCollisionSummary,
  type VehicleSpawn,
} from '../vehicles';
import {
  createVehicleVisuals,
  type VehicleVisualRole,
  type VehicleVisuals,
} from '../vehicles/VehicleVisuals';
import { createRedMesaWorld, type TerrainSystem } from '../world';

const FIXED_STEP = 1 / 60;
const INTRO_SECONDS = 2.65;
const RESTART_INTRO_SECONDS = 1.05;
const FINISH_CINEMATIC_SECONDS = 2.55;

const SPAWNS: readonly [VehicleSpawn, VehicleSpawn, VehicleSpawn, VehicleSpawn] = [
  { routeDistance: 13, lateralOffset: -2.15 },
  { routeDistance: 12, lateralOffset: 2.15 },
  { routeDistance: 6, lateralOffset: -2.15 },
  { routeDistance: 5, lateralOffset: 2.15 },
];

const ZERO_INTENT: ControlIntent = { throttle: 0, brake: 0, steer: 0, handbrake: false, recover: false };

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(57, 1, 0.08, 1900);
  private readonly input = new InputManager();
  private readonly events = new EventBus();
  private readonly quality = new QualityManager('high');
  private readonly frameMonitor = new FrameMonitor();
  private readonly world: TerrainSystem;
  private readonly terrain: DebugTerrainSampler;
  private readonly pipeline: NPRPipeline;
  private readonly lighting: NPRLightingRig;
  private readonly player: Vehicle;
  private readonly aiRacers: readonly [AIRacer, AIRacer, AIRacer];
  private readonly vehicles: readonly Vehicle[];
  private readonly states: readonly VehicleState[];
  private readonly race: RaceManager;
  private readonly visuals: readonly VehicleVisuals[];
  private readonly cameraRig: ChaseCamera;
  private readonly effects = new VehicleEffects();
  private readonly audio: AudioManager;
  private readonly ui: GameUI;
  private readonly loop: GameLoop;
  private readonly playerAutopilot: AIController;
  private readonly obstacleColliders: readonly ObstacleCollider[];
  private readonly rawIntent: ControlIntent = { ...ZERO_INTENT };
  private readonly gatedIntent: ControlIntent = { ...ZERO_INTENT };
  private readonly collisionSummary: VehicleCollisionSummary = { pairCount: 0, strongestImpact: 0 };
  private readonly crashCooldowns = new Float32Array(4);
  private readonly debugImpulse = new THREE.Vector3();
  private readonly diagnosticForward = new THREE.Vector3();
  private readonly debugApi: RallyDebugApi;
  private readonly adaptiveQualityEnabled = !new URLSearchParams(window.location.search).has('capture');

  private displayedPhase: GamePhase = 'title';
  private introRemaining = 0;
  private finishCinematicRemaining = 0;
  private resultsReady = false;
  private autopilotEnabled = false;
  private motionIntensity = 0.75;
  private frame = 0;
  private worldTime = 0;
  private uiClock = 0;
  private diagnosticsClock = 0;
  private cameraModeIndex = 0;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = createRenderer(canvas);
    this.renderer.info.autoReset = false;
    this.scene.background = new THREE.Color('#9cdfe1');

    this.world = createRedMesaWorld({ seed: 0x4d455341, buildVisuals: true });
    this.world.applyQuality(this.quality.current);
    this.terrain = new DebugTerrainSampler(this.world);
    this.scene.add(this.world);

    this.pipeline = new NPRPipeline(this.renderer, {
      postProcessingScale: this.quality.current.postProcessingScale,
      edgePassEnabled: this.quality.current.edgePassEnabled,
    });
    this.pipeline.attachAtmosphere(this.scene);
    this.pipeline.setQuality(this.quality.current);
    this.lighting = createNPRLightingRig(this.pipeline.materials, {
      shadowResolution: this.quality.current.shadowResolution,
      shadowExtent: 30,
    });
    this.scene.add(this.lighting.root);

    this.player = createPlayerVehicle(this.terrain, SPAWNS[0]);
    this.aiRacers = [
      new AIRacer(
        AGGRESSIVE_VEHICLE_DEFINITION,
        AGGRESSIVE_PERSONALITY,
        this.terrain,
        SPAWNS[1],
        0xa661,
        this.world.route.shortcut,
      ),
      new AIRacer(
        CLEAN_VEHICLE_DEFINITION,
        CLEAN_PERSONALITY,
        this.terrain,
        SPAWNS[2],
        0xc1ea,
        this.world.route.shortcut,
      ),
      new AIRacer(
        ERRATIC_VEHICLE_DEFINITION,
        ERRATIC_PERSONALITY,
        this.terrain,
        SPAWNS[3],
        0xe771,
        this.world.route.shortcut,
      ),
    ];
    this.vehicles = [this.player, ...this.aiRacers.map((racer) => racer.vehicle)];
    this.states = this.vehicles.map((vehicle) => vehicle.state);
    this.playerAutopilot = new AIController(CLEAN_PERSONALITY, this.terrain, 0x504c4159, this.world.route.shortcut);

    this.race = new RaceManager(this.terrain, this.states, {
      stageId: 'red-mesa-afterstorm-v1',
      // Normal results require physical, ordered-gate finishes from all four
      // racers. The debug harness has a separate explicit force-finish path.
      trailingRacerTimeout: Number.POSITIVE_INFINITY,
      checkpointOptions: {
        distances: this.world.route.checkpoints.filter((checkpoint) => !checkpoint.isFinish).map((checkpoint) => checkpoint.distance),
      },
      eventListener: (event) => this.handleRaceEvent(event),
    });

    const visualRoles: readonly VehicleVisualRole[] = ['player', 'aggressive', 'clean', 'erratic'];
    this.visuals = visualRoles.map((role) => createVehicleVisuals(role, {
      materials: this.pipeline.materials,
      outlines: this.pipeline.outlines,
      castShadow: true,
      outlineThickness: role === 'player' ? 1.08 : 0.96,
    }));
    for (let index = 0; index < this.visuals.length; index += 1) {
      const visual = this.visuals[index]!;
      visual.sync(this.states[index]!, 0);
      this.scene.add(visual.root);
    }

    this.scene.add(this.effects.group);
    this.effects.applyQuality(this.quality.current);
    this.obstacleColliders = this.world.obstacles.map((obstacle) => ({
      id: obstacle.id,
      center: {
        x: obstacle.position.x,
        y: obstacle.position.y + obstacle.height * 0.5,
        z: obstacle.position.z,
      },
      radius: obstacle.radius,
      halfHeight: obstacle.height * 0.5,
      restitution: obstacle.kind === 'boulder' ? 0.18 : 0.08,
      friction: obstacle.kind === 'boulder' ? 0.18 : 0.28,
      damageScale: obstacle.kind === 'timber-post' ? 0.45 : 1,
    }));

    this.cameraRig = new ChaseCamera(this.camera, this.terrain);
    this.cameraRig.setMode('cinematic');
    this.cameraRig.snap(this.player.state);
    this.lighting.follow(this.player.state.position);

    this.audio = new AudioManager(this.events);
    if (new URLSearchParams(window.location.search).has('mute')) this.audio.setVolume(0);
    this.ui = new GameUI({
      start: () => this.startFromTitle(),
      pause: () => this.pause(),
      resume: () => this.resume(),
      restart: () => this.restart(),
      title: () => this.returnToTitle(),
      quality: (preset) => this.applyQuality(preset),
      motion: (value) => { this.motionIntensity = value; },
      volume: (value) => this.audio.setVolume(value),
    });
    this.ui.setPhase('title');

    this.loop = new GameLoop(
      (dt) => this.fixedUpdate(dt),
      (_alpha, wallFrameDt) => this.render(wallFrameDt),
    );
    this.debugApi = this.createDebugApi();
    const query = new URLSearchParams(window.location.search);
    if (query.has('debug') || query.has('capture') || query.has('benchmark')) {
      window.__RALLY_DEBUG__ = this.debugApi;
    }
    resizeRenderer(this.renderer, this.camera, this.quality.current.pixelRatio);
    this.pipeline.resizeFromRenderer();
    this.publishDiagnostics();
  }

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loop.stop();
    this.input.dispose();
    this.audio.dispose();
    this.ui.dispose();
    this.effects.dispose();
    for (const visual of this.visuals) visual.dispose();
    this.lighting.dispose();
    this.pipeline.dispose();
    this.world.dispose();
    this.events.clear();
    this.renderer.dispose();
    if (window.__RALLY_DEBUG__ === this.debugApi) window.__RALLY_DEBUG__ = undefined;
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
  }

  private fixedUpdate(dt: number): void {
    this.worldTime += dt;
    this.uiClock += dt;
    this.diagnosticsClock += dt;
    for (let index = 0; index < this.crashCooldowns.length; index += 1) {
      this.crashCooldowns[index] = Math.max(0, (this.crashCooldowns[index] ?? 0) - dt);
    }

    this.input.sample(this.rawIntent);
    this.handleGlobalInput();
    if (this.race.phase === 'paused') {
      this.audio.update(this.states, dt);
      if (this.uiClock >= 0.08) this.updateUi();
      return;
    }

    if (this.introRemaining > 0) {
      this.introRemaining = Math.max(0, this.introRemaining - dt);
      this.setAllZeroControls();
      this.stepVehicles(dt, false);
      if (this.introRemaining <= 0) {
        this.race.beginCountdown();
        this.cameraRig.setMode('chase');
        this.setDisplayedPhase('countdown');
      }
    } else {
      let sourceIntent = this.rawIntent;
      if (this.autopilotEnabled && this.race.phase === 'racing') {
        this.playerAutopilot.update(dt, this.player.state, this.states, this.player.state, true);
        sourceIntent = this.playerAutopilot.intent;
      }

      let manualRecovered = false;
      if (sourceIntent.recover && this.race.phase === 'racing') {
        this.race.recoverVehicle(this.player);
        sourceIntent.recover = false;
        manualRecovered = true;
      }
      this.race.gateControl(sourceIntent, this.gatedIntent, this.player.state.id);
      this.player.stepFixed(this.gatedIntent, this.obstacleColliders, manualRecovered);

      const aiContextBase = {
        vehicles: this.states,
        player: this.player.state,
        controlsEnabled: false,
        recoveryRouteDistance: null as number | null,
      };
      for (const racer of this.aiRacers) {
        aiContextBase.controlsEnabled = this.race.controlsEnabledFor(racer.vehicle.state.id);
        aiContextBase.recoveryRouteDistance = this.race.getRecoveryRouteDistance(racer.vehicle.state.id);
        racer.stepFixed(aiContextBase, this.obstacleColliders);
      }

      resolveVehicleCollisions(this.vehicles, this.collisionSummary);
      this.race.update(dt);
      this.processVehicleEvents();
    }

    this.syncPresentation(dt);
    this.updateFinishPresentation(dt);
    this.refreshDisplayedPhase();
    if (this.uiClock >= 0.066) this.updateUi();
    if (this.diagnosticsClock >= 0.1) this.publishDiagnostics();
  }

  private stepVehicles(dt: number, controlsEnabled: boolean): void {
    this.player.stepFixed(ZERO_INTENT, this.obstacleColliders);
    const context = {
      vehicles: this.states,
      player: this.player.state,
      controlsEnabled,
      recoveryRouteDistance: null,
    };
    for (const racer of this.aiRacers) racer.stepFixed(context, this.obstacleColliders);
    resolveVehicleCollisions(this.vehicles, this.collisionSummary);
    this.processVehicleEvents();
    void dt;
  }

  private syncPresentation(dt: number): void {
    for (let index = 0; index < this.visuals.length; index += 1) {
      this.visuals[index]!.sync(this.states[index]!, dt);
    }
    this.effects.update(dt, this.states);
    this.audio.update(this.states, dt);
    const cameraPhase = this.introRemaining > 0 || this.race.phase === 'title' ? 'intro' : this.race.phase;
    this.cameraRig.update(dt, this.player.state, cameraPhase, this.worldTime, this.motionIntensity);
    this.lighting.follow(this.player.state.position);
  }

  private processVehicleEvents(): void {
    for (let index = 0; index < this.vehicles.length; index += 1) {
      const vehicle = this.vehicles[index]!;
      const state = vehicle.state;
      const events = vehicle.events;
      if (events.landed && events.landingForce > 0.08) {
        this.events.emit('landing', { vehicleId: state.id, force: events.landingForce });
        this.effects.impact(state.position, events.landingForce * 18, state.currentSurface);
        if (state.isPlayer) this.cameraRig.impulse(events.landingForce * 0.42);
      }
      if (events.impacted && events.impactForce > 0.06) {
        this.events.emit('impact', { vehicleId: state.id, force: events.impactForce * 18 });
        this.effects.impact(state.position, events.impactForce * 20, state.currentSurface);
        if (state.isPlayer) {
          this.cameraRig.impulse(events.impactForce * 0.6);
          if (events.impactForce > 0.74) this.ui.impactFlash();
        }
        if (events.impactForce > 0.34 && (this.crashCooldowns[index] ?? 0) <= 0) {
          this.race.recordCrash(state.id);
          this.crashCooldowns[index] = 1.2;
        }
      }
      if (events.surfaceChanged) {
        this.events.emit('surface', { vehicleId: state.id, surface: state.currentSurface });
        if (state.currentSurface === 'water') {
          this.effects.splash(state.position, Math.max(0.6, state.speedKph / 70));
          if (state.isPlayer) this.audio.splash(Math.max(0.6, state.speedKph / 70));
        }
      }
      if (events.recovered && state.isPlayer) this.ui.showEvent('RECOVERED TO LAST SAFE LINE', 1200);
    }
  }

  private updateFinishPresentation(dt: number): void {
    if (this.finishCinematicRemaining > 0) {
      this.finishCinematicRemaining = Math.max(0, this.finishCinematicRemaining - dt);
      this.cameraRig.setMode('cinematic');
      this.ui.setCinematic(true);
    }
    if (this.resultsReady && this.finishCinematicRemaining <= 0 && this.displayedPhase !== 'finished') {
      const splitTimes = Array.from(this.race.getSplitTimes(this.player.state.id)).filter(Number.isFinite);
      const bestSplit = splitTimes.length > 0 ? Math.min(...splitTimes) : null;
      this.ui.showResults(this.race.getResults(), this.race.bestTime, bestSplit);
      this.setDisplayedPhase('finished');
      this.ui.setCinematic(true);
    }
  }

  private updateUi(): void {
    this.uiClock = 0;
    const progress = this.race.getPlayerProgress();
    const track = this.terrain.sampleTrackData(
      this.player.state.position.x,
      this.player.state.position.z,
      this.player.state.routeDistance,
    );
    this.ui.update({
      phase: this.activePhase,
      phaseTime: this.worldTime,
      raceTime: this.race.raceTime,
      countdown: this.race.countdownRemaining,
      player: this.player.state,
      vehicles: this.states,
      checkpoint: progress.checkpointIndex,
      checkpointCount: progress.checkpointCount,
      racePosition: progress.racePosition,
      splitTime: progress.splitTime,
      gapToNearest: progress.gapToNearest,
      section: track.section,
      routeLength: this.terrain.routeLength,
      recoverable: Math.abs(this.player.state.roll) > 1.05 || Math.abs(this.player.state.pitch) > 1.25,
    });
  }

  private render(wallFrameDt: number): void {
    if (this.disposed) return;
    this.frame += 1;
    this.frameMonitor.push(wallFrameDt);
    if (resizeRenderer(this.renderer, this.camera, this.quality.current.pixelRatio)) {
      this.pipeline.resizeFromRenderer();
    }
    this.renderer.info.reset();
    this.pipeline.render(this.scene, this.camera, this.worldTime);
    if (this.adaptiveQualityEnabled && this.quality.observeFrame(wallFrameDt * 1000)) this.applyCurrentQuality();
  }

  private handleGlobalInput(): void {
    if (this.input.consumeCamera() && this.introRemaining <= 0 && this.race.phase !== 'title') {
      this.cameraModeIndex = (this.cameraModeIndex + 1) % 2;
      this.cameraRig.setMode(this.cameraModeIndex === 0 ? 'chase' : 'hood');
      this.ui.showEvent(this.cameraModeIndex === 0 ? 'CHASE CAMERA' : 'HOOD CAMERA', 650);
    }
    if (this.input.consumePause()) {
      if (this.race.phase === 'paused') this.resume(); else this.pause();
    }
    if (this.input.consumeConfirm()) {
      if (this.race.phase === 'title' && this.introRemaining <= 0) this.startFromTitle();
      else if (this.race.phase === 'paused') this.resume();
      else if (this.displayedPhase === 'finished') this.restart();
    }
  }

  private startFromTitle(): void {
    void this.audio.unlock(this.states);
    this.events.emit('uiConfirm', undefined);
    this.resetRace(INTRO_SECONDS);
    this.ui.showEvent('WASD DRIVE · SPACE HANDBRAKE · R RECOVER', 2100);
  }

  private restart(): void {
    void this.audio.unlock(this.states);
    this.events.emit('uiConfirm', undefined);
    this.resetRace(RESTART_INTRO_SECONDS);
  }

  private resetRace(introSeconds: number): void {
    this.player.reset(SPAWNS[0]);
    for (let index = 0; index < this.aiRacers.length; index += 1) this.aiRacers[index]!.reset(SPAWNS[index + 1]!);
    this.playerAutopilot.reset(SPAWNS[0].routeDistance);
    this.race.returnToTitle();
    this.effects.reset();
    this.crashCooldowns.fill(0);
    this.resultsReady = false;
    this.finishCinematicRemaining = 0;
    this.introRemaining = introSeconds;
    this.cameraModeIndex = 0;
    this.cameraRig.setMode('cinematic');
    this.cameraRig.snap(this.player.state);
    for (let index = 0; index < this.visuals.length; index += 1) {
      this.visuals[index]!.setDirt(0);
      this.visuals[index]!.setDamage(0);
      this.visuals[index]!.sync(this.states[index]!, 0);
    }
    this.setDisplayedPhase('intro');
    this.ui.setCinematic(true);
  }

  private returnToTitle(): void {
    this.player.reset(SPAWNS[0]);
    for (let index = 0; index < this.aiRacers.length; index += 1) this.aiRacers[index]!.reset(SPAWNS[index + 1]!);
    this.race.returnToTitle();
    this.introRemaining = 0;
    this.resultsReady = false;
    this.finishCinematicRemaining = 0;
    this.cameraRig.setMode('cinematic');
    this.cameraRig.snap(this.player.state);
    this.setDisplayedPhase('title');
    this.ui.setCinematic(false);
  }

  private pause(): void {
    this.race.pause();
    if (this.race.phase === 'paused') {
      this.events.emit('pause', { paused: true });
      this.setDisplayedPhase('paused');
    }
  }

  private resume(): void {
    this.race.resume();
    this.events.emit('pause', { paused: false });
    this.refreshDisplayedPhase();
  }

  private handleRaceEvent(event: RaceEvent): void {
    switch (event.type) {
      case 'countdown':
        this.ui.showEvent(`${event.value}`, 360);
        break;
      case 'go':
        this.events.emit('raceStart', undefined);
        this.ui.showEvent('GO!  CHARGE THE VALLEY', 950);
        break;
      case 'checkpoint':
        if (event.vehicleId === this.player.state.id) {
          this.events.emit('checkpoint', { index: event.checkpointIndex, split: event.splitTime ?? 0 });
          this.ui.showEvent(`GATE ${event.checkpointIndex + 1} CLEARED`, 760);
        }
        break;
      case 'missed-checkpoint':
        if (event.vehicleId === this.player.state.id) this.ui.showEvent('GATE MISSED · PRESS R', 1500);
        break;
      case 'vehicle-finished':
        if (event.vehicleId === this.player.state.id) {
          this.finishCinematicRemaining = Math.max(this.finishCinematicRemaining, FINISH_CINEMATIC_SECONDS);
          this.events.emit('raceFinish', { vehicleId: event.vehicleId, time: event.time });
          this.ui.showEvent(`${event.placement === 1 ? 'STAGE LEADER' : 'FINISH'} · ${event.time.toFixed(3)}s`, 1600);
        }
        break;
      case 'race-finished':
        this.resultsReady = true;
        this.finishCinematicRemaining = Math.max(this.finishCinematicRemaining, FINISH_CINEMATIC_SECONDS);
        this.events.emit('raceFinish', { vehicleId: this.player.state.id, time: this.race.raceTime });
        break;
      case 'paused':
      case 'resumed':
        break;
    }
  }

  private refreshDisplayedPhase(): void {
    if (this.resultsReady && this.finishCinematicRemaining <= 0) return;
    if (this.introRemaining > 0) this.setDisplayedPhase('intro');
    else if (this.race.phase !== 'finished') this.setDisplayedPhase(this.race.phase);
  }

  private setDisplayedPhase(phase: GamePhase): void {
    if (phase === this.displayedPhase) return;
    this.displayedPhase = phase;
    this.ui.setPhase(phase);
  }

  private applyQuality(preset: QualityPreset): void {
    this.quality.setPreset(preset);
    this.applyCurrentQuality();
  }

  private applyCurrentQuality(): void {
    const settings = this.quality.current;
    this.pipeline.setQuality(settings);
    this.lighting.setQuality(settings);
    this.effects.applyQuality(settings);
    this.world.applyQuality(settings);
    resizeRenderer(this.renderer, this.camera, settings.pixelRatio);
    this.pipeline.resizeFromRenderer();
  }

  private setAllZeroControls(): void {
    this.rawIntent.throttle = 0;
    this.rawIntent.brake = 0;
    this.rawIntent.steer = 0;
    this.rawIntent.handbrake = false;
    this.rawIntent.recover = false;
  }

  private get activePhase(): GamePhase {
    return this.introRemaining > 0 ? 'intro' : this.race.phase;
  }

  private publishDiagnostics(): void {
    this.diagnosticsClock = 0;
    const progress = this.race.getPlayerProgress();
    const track = this.terrain.sampleTrackData(
      this.player.state.position.x,
      this.player.state.position.z,
      this.player.state.routeDistance,
    );
    const info = this.renderer.info;
    const pipeline = this.pipeline.getDiagnostics();
    const resolution = getRendererResolution(this.renderer);
    const diagnostics: GameDiagnostics = {
      frame: this.frame,
      phase: this.activePhase,
      raceTime: this.race.raceTime,
      countdown: this.race.countdownRemaining,
      section: track.section,
      checkpoint: progress.checkpointIndex,
      checkpointCount: progress.checkpointCount,
      position: progress.racePosition,
      vehicles: this.states.map((state) => ({
        id: state.id,
        progress: state.routeProgress,
        speedKph: state.speedKph,
        surface: state.currentSurface,
        airborne: state.airborne,
      })),
      player: {
        position: { x: this.player.state.position.x, y: this.player.state.position.y, z: this.player.state.position.z },
        speedKph: this.player.state.speedKph,
        progress: this.player.state.routeProgress,
        routeDistance: this.player.state.routeDistance,
        lateralOffset: track.lateralOffset,
        headingAlignment: this.diagnosticForward
          .set(0, 0, 1)
          .applyQuaternion(this.player.state.quaternion)
          .normalize()
          .dot(track.tangent),
        surface: this.player.state.currentSurface,
        wrongWay: this.player.state.wrongWay,
      },
      renderer: {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        pipeline: {
          enabled: pipeline.enabled,
          passes: pipeline.passes,
          renderTargetWidth: pipeline.width,
          renderTargetHeight: pipeline.height,
          postProcessingScale: pipeline.postProcessingScale,
          normalAwareEdges: pipeline.normalAwareEdges,
          atmosphereSteps: pipeline.atmosphereSteps,
        },
      },
      physics: {
        engine: 'custom-arcade-4wheel',
        timestep: FIXED_STEP,
        bodies: this.vehicles.length,
        wheelContacts: this.states.reduce((count, state) => count + state.wheelStates.filter((wheel) => wheel.grounded).length, 0),
      },
      quality: { ...this.quality.current },
      metrics: this.frameMonitor.metrics,
      canvas: {
        clientWidth: resolution.cssWidth,
        clientHeight: resolution.cssHeight,
        width: resolution.bufferWidth,
        height: resolution.bufferHeight,
        dpr: resolution.pixelRatio,
        deviceDpr: resolution.devicePixelRatio,
      },
    };
    window.__THREE_GAME_DIAGNOSTICS__ = diagnostics;
  }

  private createDebugApi(): RallyDebugApi {
    const game = this;
    return {
      startRace(): void {
        game.resetRace(0);
        game.race.beginCountdown();
        for (let index = 0; index < 31; index += 1) game.race.update(0.1);
        game.cameraRig.setMode('chase');
        game.setDisplayedPhase('racing');
      },
      restart(): void { game.restart(); },
      pause(): void { game.pause(); },
      setAutopilot(enabled: boolean): void { game.autopilotEnabled = enabled; },
      teleport(section: TrackSectionId, requestedInset?: number): void {
        const sectionInset = requestedInset ?? (section === 'plateau' ? 16 : section === 'quarry' ? 210 : 42);
        const distance = Math.min(
          game.terrain.routeLength - 15,
          game.world.route.getSectionStartDistance(section) + sectionInset,
        );
        game.player.reset({ routeDistance: distance, lateralOffset: 0 });
        game.playerAutopilot.reset(distance);
        game.race.debugSynchronizeVehicle(game.player.state.id, distance);
        game.visuals[0]!.sync(game.player.state, 0);
        game.cameraRig.snap(game.player.state);
        game.publishDiagnostics();
      },
      setSpeed(speedKph: number): void { game.player.setSpeed(speedKph); },
      triggerJump(): void {
        game.debugImpulse.set(0, game.player.definition.tuning.mass * 9.5, 0);
        game.player.applyImpulse(game.debugImpulse);
      },
      triggerCollision(): void {
        game.player.registerImpact(0.92);
        game.debugImpulse.set(game.player.definition.tuning.mass * 3.5, 0.4, 0);
        game.player.applyImpulse(game.debugImpulse);
        game.effects.impact(game.player.state.position, 18, game.player.state.currentSurface);
        game.cameraRig.impulse(0.6);
      },
      forceSurface(surface: SurfaceType | null): void { game.terrain.forcedSurface = surface; },
      bunchOpponents(): void {
        const distance = game.player.state.routeDistance;
        const offsets = [-4.5, 4.5, 0] as const;
        const advances = [9, 4, -8] as const;
        for (let index = 0; index < game.aiRacers.length; index += 1) {
          const racer = game.aiRacers[index]!;
          racer.reset({
            routeDistance: Math.max(0, Math.min(game.terrain.routeLength - 5, distance + advances[index]!)),
            lateralOffset: offsets[index],
          });
          game.race.debugSynchronizeVehicle(racer.vehicle.state.id, racer.vehicle.state.routeDistance);
        }
      },
      finishRace(): void {
        // A capture may request a finish immediately after restart. Cancel the
        // intro so it cannot later begin a new countdown over valid results.
        game.introRemaining = 0;
        game.race.forceFinishRace();
      },
      simulatePhysicalRace(maxRaceSeconds = 480) {
        const limitSeconds = THREE.MathUtils.clamp(maxRaceSeconds, 60, 900);
        game.resetRace(0);
        game.race.beginCountdown();
        for (let index = 0; index < 31; index += 1) game.race.update(0.1);
        game.autopilotEnabled = true;

        let steps = 0;
        const maxSteps = Math.ceil(limitSeconds / FIXED_STEP);
        while (game.race.phase === 'racing' && steps < maxSteps) {
          const playerIntent = game.playerAutopilot.update(
            FIXED_STEP,
            game.player.state,
            game.states,
            game.player.state,
            game.race.controlsEnabledFor(game.player.state.id),
          );
          let recovered = false;
          if (playerIntent.recover) {
            game.race.recoverVehicle(game.player);
            recovered = true;
          }
          game.race.gateControl(playerIntent, game.gatedIntent, game.player.state.id);
          if (recovered) game.gatedIntent.recover = false;
          game.player.stepFixed(game.gatedIntent, game.obstacleColliders, recovered);

          const context = {
            vehicles: game.states,
            player: game.player.state,
            controlsEnabled: false,
            recoveryRouteDistance: null as number | null,
          };
          for (const racer of game.aiRacers) {
            context.controlsEnabled = game.race.controlsEnabledFor(racer.vehicle.state.id);
            context.recoveryRouteDistance = game.race.getRecoveryRouteDistance(racer.vehicle.state.id);
            racer.stepFixed(context, game.obstacleColliders);
          }
          resolveVehicleCollisions(game.vehicles, game.collisionSummary);
          game.race.update(FIXED_STEP);
          steps += 1;
        }

        game.publishDiagnostics();
        return {
          completed: game.race.phase === 'finished',
          simulatedSeconds: game.race.raceTime,
          steps,
          racers: game.states.map((state) => {
            const progress = game.race.getProgress(state.id);
            return {
              id: state.id,
              finished: progress.finished,
              finishTime: state.finishTime,
              routeDistance: state.routeDistance,
              checkpoint: progress.checkpointIndex,
              checkpointCount: progress.checkpointCount,
              placement: progress.racePosition,
              wrongWay: progress.invalidDirection,
            };
          }),
        };
      },
      setCamera(mode: CameraMode): void {
        game.cameraRig.setMode(mode);
        game.cameraRig.snap(game.player.state);
      },
      inspectCamera() {
        const direction = game.player.state.position.clone().sub(game.camera.position);
        const distance = direction.length();
        const raycaster = new THREE.Raycaster(game.camera.position, direction.normalize(), 0, distance);
        return {
          camera: { x: game.camera.position.x, y: game.camera.position.y, z: game.camera.position.z },
          player: {
            x: game.player.state.position.x,
            y: game.player.state.position.y,
            z: game.player.state.position.z,
          },
          blockers: raycaster.intersectObject(game.world, true).slice(0, 8).map((hit) => ({
            name: hit.object.name,
            parent: hit.object.parent?.name ?? '',
            distance: hit.distance,
          })),
        };
      },
      setQuality(preset: QualityPreset): void { game.applyQuality(preset); },
      getState(): GameDiagnostics | undefined { return window.__THREE_GAME_DIAGNOSTICS__; },
    };
  }
}
