import type { SurfaceType, TrackSectionId } from '../types/contracts';

export type AIPersonalityId = 'aggressive' | 'clean' | 'erratic';

export interface AIPersonality {
  id: AIPersonalityId;
  displayName: string;
  sectionSpeed: Readonly<Record<TrackSectionId, number>>;
  surfaceSpeedScale: Readonly<Record<SurfaceType, number>>;
  steeringGain: number;
  throttleAggression: number;
  brakeMargin: number;
  lookAheadBase: number;
  lookAheadSpeedScale: number;
  avoidanceStrength: number;
  overtakeBias: number;
  rockSplitOffsetRatio: number;
  lineWander: number;
  jumpCaution: number;
  mistakeChancePerSecond: number;
  mistakeDurationMin: number;
  mistakeDurationMax: number;
  recoveryDelay: number;
  rubberBandStrength: number;
}

const SURFACE_SPEED: Readonly<Record<SurfaceType, number>> = {
  gravel: 1,
  sand: 0.82,
  mud: 0.7,
  rock: 0.66,
  water: 0.58,
};

export const AGGRESSIVE_PERSONALITY: AIPersonality = {
  id: 'aggressive',
  displayName: 'Aggressive pickup',
  sectionSpeed: sectionSpeeds({
    plateau: 34,
    descent: 31,
    switchbacks: 20,
    'rock-split': 25,
    river: 18,
    floodplain: 28,
    'sand-wash': 29,
    quarry: 21,
    ridge: 33,
    outpost: 38,
  }),
  surfaceSpeedScale: SURFACE_SPEED,
  steeringGain: 1.42,
  throttleAggression: 1.08,
  brakeMargin: 1.7,
  lookAheadBase: 10,
  lookAheadSpeedScale: 0.62,
  avoidanceStrength: 0.72,
  overtakeBias: 0.7,
  rockSplitOffsetRatio: -0.36,
  lineWander: 0.05,
  jumpCaution: 0.78,
  mistakeChancePerSecond: 0.025,
  mistakeDurationMin: 0.45,
  mistakeDurationMax: 1.15,
  recoveryDelay: 4.2,
  rubberBandStrength: 0.035,
};

export const CLEAN_PERSONALITY: AIPersonality = {
  id: 'clean',
  displayName: 'Clean expedition',
  sectionSpeed: sectionSpeeds({
    plateau: 32,
    descent: 29,
    switchbacks: 21,
    'rock-split': 22,
    river: 17,
    floodplain: 27,
    'sand-wash': 28,
    quarry: 22,
    ridge: 32,
    outpost: 37,
  }),
  surfaceSpeedScale: SURFACE_SPEED,
  steeringGain: 1.25,
  throttleAggression: 0.96,
  brakeMargin: 2.8,
  lookAheadBase: 13,
  lookAheadSpeedScale: 0.72,
  avoidanceStrength: 1.05,
  overtakeBias: 0.42,
  rockSplitOffsetRatio: 0.28,
  lineWander: 0.015,
  jumpCaution: 1.06,
  mistakeChancePerSecond: 0.004,
  mistakeDurationMin: 0.3,
  mistakeDurationMax: 0.65,
  recoveryDelay: 3.4,
  rubberBandStrength: 0.025,
};

export const ERRATIC_PERSONALITY: AIPersonality = {
  id: 'erratic',
  displayName: 'Erratic crawler',
  sectionSpeed: sectionSpeeds({
    plateau: 30,
    descent: 27,
    switchbacks: 22,
    'rock-split': 24,
    river: 16,
    floodplain: 25,
    'sand-wash': 27,
    quarry: 20,
    ridge: 29,
    outpost: 35,
  }),
  surfaceSpeedScale: SURFACE_SPEED,
  steeringGain: 1.62,
  throttleAggression: 1.03,
  brakeMargin: 1.4,
  lookAheadBase: 8,
  lookAheadSpeedScale: 0.52,
  avoidanceStrength: 0.88,
  overtakeBias: 0.5,
  rockSplitOffsetRatio: 0.38,
  lineWander: 0.18,
  jumpCaution: 0.7,
  mistakeChancePerSecond: 0.05,
  mistakeDurationMin: 0.55,
  mistakeDurationMax: 1.55,
  recoveryDelay: 4.8,
  rubberBandStrength: 0.04,
};

export const AI_PERSONALITIES: Readonly<Record<AIPersonalityId, AIPersonality>> = {
  aggressive: AGGRESSIVE_PERSONALITY,
  clean: CLEAN_PERSONALITY,
  erratic: ERRATIC_PERSONALITY,
};

function sectionSpeeds(values: Record<TrackSectionId, number>): Readonly<Record<TrackSectionId, number>> {
  return values;
}

