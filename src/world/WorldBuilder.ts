import { TerrainSystem, type TerrainSystemOptions } from './TerrainSystem';

/** Small construction boundary used by the game orchestrator and deterministic tests. */
export class WorldBuilder {
  constructor(private readonly options: TerrainSystemOptions = {}) {}

  build(): TerrainSystem {
    return new TerrainSystem(this.options);
  }
}

export function createRedMesaWorld(options: TerrainSystemOptions = {}): TerrainSystem {
  return new WorldBuilder(options).build();
}

