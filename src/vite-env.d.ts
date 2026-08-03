/// <reference types="vite/client" />

import type { GameDiagnostics, RallyDebugApi } from './types/contracts';

declare global {
  interface Window {
    __THREE_GAME_DIAGNOSTICS__?: GameDiagnostics;
    __RALLY_DEBUG__?: RallyDebugApi;
  }
}

export {};
