import * as THREE from 'three';
import type { SurfaceType, VehicleState, WheelState } from '../types/contracts';
import { OutlineRegistry } from '../rendering/OutlinePass';
import {
  ToonMaterialLibrary,
  ToonSurfaceMaterial,
  type ToonPalette,
} from '../rendering/ToonMaterial';

export type VehicleVisualRole = 'player' | 'aggressive' | 'clean' | 'erratic';
export type WheelCorner = 'front-left' | 'front-right' | 'rear-left' | 'rear-right';

export interface VehicleVisualSpecification {
  readonly role: VehicleVisualRole;
  readonly name: string;
  readonly wheelbase: number;
  readonly trackWidth: number;
  readonly bodyLength: number;
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  readonly rideHeight: number;
  readonly suspensionTravel: number;
  readonly wheelRadius: number;
  readonly wheelWidth: number;
  readonly paintBands: readonly [string, string, string, string];
  readonly secondaryBands: readonly [string, string, string, string];
  readonly accent: string;
  readonly raceNumber: string;
}

export interface VehicleVisualOptions {
  materials?: ToonMaterialLibrary;
  outlines?: OutlineRegistry;
  castShadow?: boolean;
  outlineThickness?: number;
}

export interface VehicleWheelVisual {
  readonly corner: WheelCorner;
  readonly stateIndex: number;
  readonly root: THREE.Group;
  readonly steeringPivot: THREE.Group;
  readonly spinPivot: THREE.Group;
  readonly shock: THREE.Mesh;
  readonly upperArm: THREE.Mesh;
  readonly lowerArm: THREE.Mesh;
  readonly restPosition: THREE.Vector3;
}

export interface VehicleVisualDiagnostics {
  meshes: number;
  instancedMeshes: number;
  geometries: number;
  materials: number;
  textures: number;
  triangles: number;
  hasCollisionProxy: boolean;
  outlinedMeshes: number;
}

export interface VehicleVisualStateHooks {
  dirt: number;
  brake: number;
  exhaust: number;
  damage: number;
}

interface HullSection {
  z: number;
  lowerWidth: number;
  shoulderWidth: number;
  roofWidth: number;
  bottom: number;
  shoulder: number;
  top: number;
}

interface InternalWheelVisual extends VehicleWheelVisual {
  readonly upperMount: THREE.Vector3;
  readonly lowerMount: THREE.Vector3;
}

interface VehicleMaterials {
  paint: ToonSurfaceMaterial;
  secondary: ToonSurfaceMaterial;
  accent: ToonSurfaceMaterial;
  trim: ToonSurfaceMaterial;
  metal: ToonSurfaceMaterial;
  rubber: ToonSurfaceMaterial;
  glass: ToonSurfaceMaterial;
  dirt: ToonSurfaceMaterial;
  brake: ToonSurfaceMaterial;
  headlight: ToonSurfaceMaterial;
  exhaust: ToonSurfaceMaterial;
}

interface BuildContext {
  readonly specification: VehicleVisualSpecification;
  readonly root: THREE.Group;
  readonly body: THREE.Group;
  readonly wheelLayer: THREE.Group;
  readonly materials: VehicleMaterials;
  readonly materialLibrary: ToonMaterialLibrary;
  readonly outlines: OutlineRegistry;
  readonly geometries: Set<THREE.BufferGeometry>;
  readonly textures: Set<THREE.Texture>;
  readonly outlineMeshes: THREE.Mesh[];
  readonly dirtMeshes: THREE.Mesh[];
  readonly brakeLights: THREE.Mesh[];
  readonly exhaustFlares: THREE.Mesh[];
  readonly exhaustSockets: THREE.Object3D[];
  readonly dustSockets: THREE.Object3D[];
  readonly damagePanels: THREE.Mesh[];
  readonly castShadow: boolean;
  readonly outlineThickness: number;
  readonly unitRodGeometry: THREE.CylinderGeometry;
}

const SPECS: Record<VehicleVisualRole, VehicleVisualSpecification> = {
  player: {
    role: 'player', name: 'Mesa Lynx', wheelbase: 2.52, trackWidth: 1.92,
    bodyLength: 3.58, bodyWidth: 1.82, bodyHeight: 1.42, rideHeight: 0.5,
    suspensionTravel: 0.42, wheelRadius: 0.48, wheelWidth: 0.3,
    paintBands: ['#073d45', '#8b2930', '#e34b38', '#ff8a4e'],
    secondaryBands: ['#0a3940', '#8f5a2e', '#e4a247', '#ffd47d'],
    accent: '#dfff3f', raceNumber: '17',
  },
  aggressive: {
    role: 'aggressive', name: 'Cinder Jack', wheelbase: 3.12, trackWidth: 2.16,
    bodyLength: 4.46, bodyWidth: 2.08, bodyHeight: 1.52, rideHeight: 0.57,
    suspensionTravel: 0.5, wheelRadius: 0.54, wheelWidth: 0.35,
    paintBands: ['#083c43', '#5e2735', '#a6373f', '#e05a46'],
    secondaryBands: ['#082f36', '#313e43', '#59686a', '#99a09a'],
    accent: '#ffbe35', raceNumber: '42',
  },
  clean: {
    role: 'clean', name: 'Aero Nomad', wheelbase: 3.26, trackWidth: 1.88,
    bodyLength: 4.62, bodyWidth: 1.9, bodyHeight: 1.62, rideHeight: 0.49,
    suspensionTravel: 0.36, wheelRadius: 0.47, wheelWidth: 0.28,
    paintBands: ['#073b43', '#17636b', '#2f9b9b', '#73d0bd'],
    secondaryBands: ['#113b43', '#40515a', '#7b8581', '#c6c4ae'],
    accent: '#ffe457', raceNumber: '08',
  },
  erratic: {
    role: 'erratic', name: 'Kestrel Buggy', wheelbase: 2.12, trackWidth: 1.76,
    bodyLength: 3.1, bodyWidth: 1.66, bodyHeight: 1.36, rideHeight: 0.62,
    suspensionTravel: 0.58, wheelRadius: 0.5, wheelWidth: 0.29,
    paintBands: ['#073d43', '#486525', '#88ad32', '#cfe447'],
    secondaryBands: ['#0c3440', '#3b3c61', '#655c94', '#a78ac4'],
    accent: '#ff6545', raceNumber: '31',
  },
};

const UP = new THREE.Vector3(0, 1, 0);
const tempDirection = new THREE.Vector3();
const tempMidpoint = new THREE.Vector3();
const tempQuaternion = new THREE.Quaternion();
const tempMatrix = new THREE.Matrix4();
const tempPosition = new THREE.Vector3();
const tempScale = new THREE.Vector3();

function paintPalette(
  bands: readonly [string, string, string, string],
  highlight = '#ffe6b8',
): Partial<ToonPalette> {
  return {
    bands,
    thresholds: [0.21, 0.5, 0.76],
    highlight,
    highlightThreshold: 0.69,
    atmosphereInfluence: 0.35,
    hatchOpacity: 0.065,
  };
}

function signalPalette(
  shadow: string,
  mid: string,
  light: string,
  highlight = '#ffffff',
): Partial<ToonPalette> {
  return {
    bands: [shadow, mid, light], thresholds: [0.24, 0.61], highlight,
    highlightThreshold: 0.52, atmosphereInfluence: 0.08, hatchOpacity: 0,
  };
}

function createVehicleMaterials(
  library: ToonMaterialLibrary,
  specification: VehicleVisualSpecification,
): VehicleMaterials {
  return {
    paint: library.create('vehiclePaint', { palette: paintPalette(specification.paintBands) }),
    secondary: library.create('vehiclePaint', { palette: paintPalette(specification.secondaryBands, '#f8e2bc') }),
    accent: library.create('vehiclePaint', {
      palette: signalPalette('#194349', specification.accent, specification.accent, '#fffbd8'),
    }),
    trim: library.get('trim'),
    metal: library.get('metal'),
    rubber: library.get('rubber'),
    glass: library.get('glass'),
    dirt: library.create('mud', { opacity: 0, transparent: true, depthWrite: false }),
    brake: library.create('signal', {
      palette: signalPalette('#451d24', '#d43632', '#ff4d3f'), emissive: '#ff281d', emissiveStrength: 0.12,
    }),
    headlight: library.create('signal', {
      palette: signalPalette('#174d53', '#b7e6da', '#f7ffe6'), emissive: '#d8fff0', emissiveStrength: 0.46,
    }),
    exhaust: library.create('signal', {
      palette: signalPalette('#4a2230', '#e24c31', '#ffd04d'), emissive: '#ff8b2e', emissiveStrength: 0.35,
    }),
  };
}

function createHullGeometry(sections: readonly HullSection[]): THREE.BufferGeometry {
  const ringSize = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  sections.forEach((section, sectionIndex) => {
    const ring: Array<readonly [number, number]> = [
      [-section.lowerWidth, section.bottom],
      [section.lowerWidth, section.bottom],
      [section.shoulderWidth, section.shoulder],
      [section.roofWidth, section.top],
      [-section.roofWidth, section.top],
      [-section.shoulderWidth, section.shoulder],
    ];
    ring.forEach(([x, y], ringIndex) => {
      positions.push(x, y, section.z);
      uvs.push(sectionIndex / Math.max(1, sections.length - 1), ringIndex / ringSize);
    });
  });

  for (let sectionIndex = 0; sectionIndex < sections.length - 1; sectionIndex += 1) {
    const current = sectionIndex * ringSize;
    const next = (sectionIndex + 1) * ringSize;
    for (let ringIndex = 0; ringIndex < ringSize; ringIndex += 1) {
      const adjacent = (ringIndex + 1) % ringSize;
      const a = current + ringIndex;
      const b = current + adjacent;
      const c = next + adjacent;
      const d = next + ringIndex;
      indices.push(a, b, d, b, c, d);
    }
  }
  for (let ringIndex = 1; ringIndex < ringSize - 1; ringIndex += 1) {
    indices.push(0, ringIndex + 1, ringIndex);
    const end = (sections.length - 1) * ringSize;
    indices.push(end, end + ringIndex, end + ringIndex + 1);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function createArchGeometry(radius: number, band: number, depth: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const segments = 12;
  for (let index = 0; index <= segments; index += 1) {
    const angle = (index / segments) * Math.PI;
    const x = Math.cos(angle) * (radius + band);
    const y = Math.sin(angle) * (radius + band);
    if (index === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let index = segments; index >= 0; index -= 1) {
    const angle = (index / segments) * Math.PI;
    shape.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
  }
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    bevelEnabled: true,
    bevelSegments: 1,
    bevelSize: 0.018,
    bevelThickness: 0.018,
  });
}

function createPanelShape(points: readonly (readonly [number, number])[]): THREE.ShapeGeometry {
  const shape = new THREE.Shape();
  points.forEach(([x, y], index) => {
    if (index === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 1);
}

function addMesh(
  context: BuildContext,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  name: string,
  parent: THREE.Object3D = context.body,
  outlined = false,
  outlineMultiplier = 1,
): THREE.Mesh {
  context.geometries.add(geometry);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  // Only silhouette-bearing meshes enter the hard shadow map. Small trim still
  // reads through the normal edge pass without multiplying shadow draw calls.
  mesh.castShadow = context.castShadow && outlined;
  mesh.receiveShadow = false;
  parent.add(mesh);
  if (outlined) {
    const outline = context.outlines.attach(mesh, outlineMultiplier * context.outlineThickness);
    context.outlineMeshes.push(outline);
  }
  return mesh;
}

function setRodBetween(mesh: THREE.Mesh, start: THREE.Vector3, end: THREE.Vector3, radius: number): void {
  tempDirection.subVectors(end, start);
  const length = Math.max(0.001, tempDirection.length());
  tempDirection.multiplyScalar(1 / length);
  tempMidpoint.addVectors(start, end).multiplyScalar(0.5);
  tempQuaternion.setFromUnitVectors(UP, tempDirection);
  mesh.position.copy(tempMidpoint);
  mesh.quaternion.copy(tempQuaternion);
  mesh.scale.set(radius, length, radius);
}

function addRod(
  context: BuildContext,
  start: THREE.Vector3,
  end: THREE.Vector3,
  radius: number,
  material: THREE.Material,
  name: string,
  parent: THREE.Object3D = context.body,
  outlined = false,
): THREE.Mesh {
  const mesh = addMesh(context, context.unitRodGeometry, material, name, parent, outlined, 0.72);
  setRodBetween(mesh, start, end, radius);
  return mesh;
}

function createLiveryTexture(specification: VehicleVisualSpecification): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Unable to create procedural vehicle livery canvas.');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = specification.accent;
  context.beginPath();
  context.moveTo(4, 42);
  context.lineTo(66, 8);
  context.lineTo(96, 8);
  context.lineTo(36, 42);
  context.closePath();
  context.fill();
  context.strokeStyle = '#fff4cf';
  context.lineWidth = 5;
  context.beginPath();
  context.moveTo(8, 51);
  context.lineTo(72, 16);
  context.stroke();
  context.fillStyle = '#fff8dc';
  context.font = '900 30px system-ui, sans-serif';
  context.textAlign = 'right';
  context.textBaseline = 'middle';
  context.fillText(specification.raceNumber, 124, 37);
  const texture = new THREE.CanvasTexture(canvas);
  texture.name = `${specification.role}-procedural-livery`;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function addSideLivery(context: BuildContext, y: number, z: number, width = 1.05): void {
  const texture = createLiveryTexture(context.specification);
  context.textures.add(texture);
  const decalMaterial = context.materialLibrary.create('decal', {
    map: texture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const geometry = new THREE.PlaneGeometry(width, 0.46);
  context.geometries.add(geometry);
  const decals = new THREE.InstancedMesh(geometry, decalMaterial, 2);
  decals.name = `${context.specification.role}-side-liveries`;
  decals.castShadow = false;
  decals.renderOrder = 2;
  tempScale.set(1, 1, 1);
  for (let index = 0; index < 2; index += 1) {
    const side = index === 0 ? -1 : 1;
    tempPosition.set(side * (context.specification.bodyWidth * 0.5 + 0.012), y, z);
    tempQuaternion.setFromAxisAngle(UP, side * Math.PI * 0.5);
    tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
    decals.setMatrixAt(index, tempMatrix);
  }
  decals.instanceMatrix.needsUpdate = true;
  context.body.add(decals);
}

function addSideWindows(
  context: BuildContext,
  points: readonly (readonly [number, number])[],
  sideX: number,
  zOffset = 0,
): void {
  const geometry = createPanelShape(points);
  context.geometries.add(geometry);
  const windows = new THREE.InstancedMesh(geometry, context.materials.glass, 2);
  windows.name = `${context.specification.role}-side-windows`;
  windows.castShadow = false;
  tempScale.set(1, 1, 1);
  for (let index = 0; index < 2; index += 1) {
    const side = index === 0 ? -1 : 1;
    tempPosition.set(side * sideX, 0, zOffset);
    tempQuaternion.setFromAxisAngle(UP, side * Math.PI * 0.5);
    tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
    windows.setMatrixAt(index, tempMatrix);
  }
  windows.instanceMatrix.needsUpdate = true;
  context.body.add(windows);
}

function addWheelArches(context: BuildContext, archScale = 1): void {
  const specification = context.specification;
  const geometry = createArchGeometry(
    specification.wheelRadius * (1.07 + (archScale - 1) * 0.16),
    0.11 * archScale,
    0.075 * archScale,
  );
  context.geometries.add(geometry);
  const positions: Array<readonly [number, number]> = [
    [specification.trackWidth * 0.5, specification.wheelbase * 0.5],
    [-specification.trackWidth * 0.5, specification.wheelbase * 0.5],
    [specification.trackWidth * 0.5, -specification.wheelbase * 0.5],
    [-specification.trackWidth * 0.5, -specification.wheelbase * 0.5],
  ];
  positions.forEach(([x, z], index) => {
    const side = Math.sign(x);
    const arch = addMesh(
      context,
      geometry,
      index < 2 ? context.materials.paint : context.materials.secondary,
      `${specification.role}-wheel-arch-${index}`,
      context.body,
      true,
      0.82,
    );
    arch.position.set(x - side * 0.04, -specification.rideHeight, z);
    arch.rotation.y = side * Math.PI * 0.5;
  });
}

function addStaticFrame(
  context: BuildContext,
  points: readonly THREE.Vector3[],
  radius: number,
  material: THREE.Material,
  prefix: string,
  closed = false,
): void {
  const segmentCount = points.length - 1 + (closed && points.length > 2 ? 1 : 0);
  const frame = new THREE.InstancedMesh(context.unitRodGeometry, material, segmentCount);
  frame.name = prefix;
  frame.castShadow = false;
  frame.receiveShadow = false;
  frame.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  for (let index = 0; index < segmentCount; index += 1) {
    const start = points[index];
    const end = index === points.length - 1 ? points[0] : points[index + 1];
    tempDirection.subVectors(end, start);
    const length = Math.max(0.001, tempDirection.length());
    tempDirection.multiplyScalar(1 / length);
    tempMidpoint.addVectors(start, end).multiplyScalar(0.5);
    tempQuaternion.setFromUnitVectors(UP, tempDirection);
    tempScale.set(radius, length, radius);
    tempMatrix.compose(tempMidpoint, tempQuaternion, tempScale);
    frame.setMatrixAt(index, tempMatrix);
  }
  frame.instanceMatrix.needsUpdate = true;
  context.body.add(frame);
}

function addLightsAndExhaust(context: BuildContext, frontZ: number, rearZ: number, width: number): void {
  const lightGeometry = new THREE.BoxGeometry(0.28, 0.16, 0.07, 1, 1, 1);
  context.geometries.add(lightGeometry);
  const headlights = new THREE.InstancedMesh(lightGeometry, context.materials.headlight, 2);
  headlights.name = `${context.specification.role}-headlights`;
  const brakes = new THREE.InstancedMesh(lightGeometry, context.materials.brake, 2);
  brakes.name = `${context.specification.role}-brake-lights`;
  tempQuaternion.identity();
  tempScale.set(1, 1, 1);
  for (let index = 0; index < 2; index += 1) {
    const side = index === 0 ? -1 : 1;
    tempPosition.set(side * width * 0.31, 0.25, frontZ);
    tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
    headlights.setMatrixAt(index, tempMatrix);
    tempPosition.set(side * width * 0.31, 0.22, rearZ);
    tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
    brakes.setMatrixAt(index, tempMatrix);
  }
  headlights.instanceMatrix.needsUpdate = true;
  brakes.instanceMatrix.needsUpdate = true;
  headlights.castShadow = false;
  brakes.castShadow = false;
  context.body.add(headlights, brakes);
  context.brakeLights.push(brakes);

  const tipGeometry = new THREE.CylinderGeometry(0.07, 0.082, 0.25, 8, 1, true);
  const flareGeometry = new THREE.ConeGeometry(0.095, 0.34, 7, 1, true);
  for (const side of [-1, 1] as const) {
    const socket = new THREE.Object3D();
    socket.name = `${context.specification.role}-exhaust-socket-${side}`;
    socket.position.set(side * width * 0.25, -0.26, rearZ - 0.08);
    context.body.add(socket);
    context.exhaustSockets.push(socket);
    const tip = addMesh(context, tipGeometry, context.materials.metal, `${context.specification.role}-exhaust-tip-${side}`, socket);
    tip.rotation.x = Math.PI * 0.5;
    tip.position.z = -0.1;
    const flare = addMesh(context, flareGeometry, context.materials.exhaust, `${context.specification.role}-exhaust-flare-${side}`, socket);
    flare.rotation.x = -Math.PI * 0.5;
    flare.position.z = -0.34;
    flare.visible = false;
    flare.castShadow = false;
    context.exhaustFlares.push(flare);
  }
}

function addDirtSkirts(context: BuildContext, length: number, y = -0.19): void {
  const geometry = new THREE.BoxGeometry(0.045, 0.3, length, 1, 1, 3);
  context.geometries.add(geometry);
  const dirt = new THREE.InstancedMesh(geometry, context.materials.dirt, 2);
  dirt.name = `${context.specification.role}-dirt-skirts`;
  tempQuaternion.identity();
  tempScale.set(1, 1, 1);
  for (let index = 0; index < 2; index += 1) {
    const side = index === 0 ? -1 : 1;
    tempPosition.set(side * (context.specification.bodyWidth * 0.5 + 0.026), y, -0.04);
    tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
    dirt.setMatrixAt(index, tempMatrix);
  }
  dirt.instanceMatrix.needsUpdate = true;
  dirt.visible = false;
  dirt.castShadow = false;
  dirt.renderOrder = 2;
  context.body.add(dirt);
  context.dirtMeshes.push(dirt);
}

function addDriverSilhouette(context: BuildContext, position: THREE.Vector3, exposed = false): void {
  const torsoGeometry = new THREE.CapsuleGeometry(0.16, 0.28, 3, 6);
  const headGeometry = new THREE.IcosahedronGeometry(0.15, 1);
  const torso = addMesh(context, torsoGeometry, context.materials.trim, `${context.specification.role}-driver-torso`);
  torso.position.copy(position);
  torso.castShadow = exposed;
  const head = addMesh(context, headGeometry, context.materials.trim, `${context.specification.role}-driver-head`);
  head.position.copy(position).add(new THREE.Vector3(0, 0.36, 0.02));
  head.castShadow = exposed;
}

function addCollisionProxy(context: BuildContext): THREE.Mesh {
  const specification = context.specification;
  const geometry = new THREE.BoxGeometry(
    specification.bodyWidth * 0.88,
    specification.bodyHeight * 0.62,
    specification.bodyLength * 0.84,
  );
  context.geometries.add(geometry);
  const material = new THREE.MeshBasicMaterial({ color: '#ffffff', wireframe: true });
  const proxy = new THREE.Mesh(geometry, material);
  proxy.name = `${specification.role}-collision-proxy`;
  proxy.position.y = 0.08;
  proxy.visible = false;
  proxy.userData.isCollisionProxy = true;
  context.root.add(proxy);
  return proxy;
}

function createWheelVisuals(context: BuildContext): InternalWheelVisual[] {
  const specification = context.specification;
  const tireGeometry = new THREE.CylinderGeometry(
    specification.wheelRadius,
    specification.wheelRadius,
    specification.wheelWidth,
    16,
    1,
    false,
  );
  const rimGeometry = new THREE.CylinderGeometry(
    specification.wheelRadius * 0.48,
    specification.wheelRadius * 0.48,
    specification.wheelWidth * 1.04,
    10,
    1,
    false,
  );
  const hubGeometry = new THREE.CylinderGeometry(0.105, 0.105, specification.wheelWidth * 1.13, 8, 1);
  const sidewallGeometry = new THREE.TorusGeometry(
    specification.wheelRadius * 0.74,
    specification.wheelRadius * 0.065,
    5,
    16,
  );
  const treadGeometry = new THREE.BoxGeometry(
    specification.wheelWidth * 0.92,
    specification.wheelRadius * 0.095,
    specification.wheelRadius * 0.2,
  );
  [tireGeometry, rimGeometry, hubGeometry, sidewallGeometry, treadGeometry].forEach((geometry) => {
    context.geometries.add(geometry);
  });

  const wheelDefinitions: Array<readonly [WheelCorner, number, number, number]> = [
    ['front-left', 0, -1, 1],
    ['front-right', 1, 1, 1],
    ['rear-left', 2, -1, -1],
    ['rear-right', 3, 1, -1],
  ];
  return wheelDefinitions.map(([corner, stateIndex, side, axle]) => {
    const restPosition = new THREE.Vector3(
      side * specification.trackWidth * 0.5,
      -specification.rideHeight,
      axle * specification.wheelbase * 0.5,
    );
    const wheelRoot = new THREE.Group();
    wheelRoot.name = `${specification.role}-${corner}-wheel-root`;
    wheelRoot.position.copy(restPosition);
    const steeringPivot = new THREE.Group();
    steeringPivot.name = `${specification.role}-${corner}-steering`;
    const spinPivot = new THREE.Group();
    spinPivot.name = `${specification.role}-${corner}-spin`;
    steeringPivot.add(spinPivot);
    wheelRoot.add(steeringPivot);
    context.wheelLayer.add(wheelRoot);

    const tire = addMesh(context, tireGeometry, context.materials.rubber, `${specification.role}-${corner}-tire`, spinPivot, true, 0.9);
    tire.rotation.z = Math.PI * 0.5;
    const rim = addMesh(context, rimGeometry, context.materials.secondary, `${specification.role}-${corner}-rim`, spinPivot);
    rim.rotation.z = Math.PI * 0.5;
    const hub = addMesh(context, hubGeometry, context.materials.metal, `${specification.role}-${corner}-hub`, spinPivot);
    hub.rotation.z = Math.PI * 0.5;
    const sidewallRings = new THREE.InstancedMesh(sidewallGeometry, context.materials.trim, 2);
    sidewallRings.name = `${specification.role}-${corner}-rim-rings`;
    sidewallRings.castShadow = false;
    tempQuaternion.setFromAxisAngle(UP, Math.PI * 0.5);
    tempScale.set(1, 1, 1);
    for (let ringIndex = 0; ringIndex < 2; ringIndex += 1) {
      tempPosition.set((ringIndex === 0 ? -1 : 1) * specification.wheelWidth * 0.51, 0, 0);
      tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
      sidewallRings.setMatrixAt(ringIndex, tempMatrix);
    }
    sidewallRings.instanceMatrix.needsUpdate = true;
    spinPivot.add(sidewallRings);

    const treadCount = specification.role === 'aggressive' ? 18 : 16;
    const treads = new THREE.InstancedMesh(treadGeometry, context.materials.rubber, treadCount);
    treads.name = `${specification.role}-${corner}-tread-blocks`;
    treads.castShadow = context.castShadow;
    treads.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    for (let treadIndex = 0; treadIndex < treadCount; treadIndex += 1) {
      const angle = (treadIndex / treadCount) * Math.PI * 2;
      tempPosition.set(
        (treadIndex % 2 === 0 ? -1 : 1) * specification.wheelWidth * 0.045,
        Math.cos(angle) * (specification.wheelRadius + specification.wheelRadius * 0.048),
        Math.sin(angle) * (specification.wheelRadius + specification.wheelRadius * 0.048),
      );
      tempQuaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle);
      tempScale.set(1, 1, 1);
      tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
      treads.setMatrixAt(treadIndex, tempMatrix);
    }
    treads.instanceMatrix.needsUpdate = true;
    spinPivot.add(treads);

    const upperMount = new THREE.Vector3(
      side * (specification.trackWidth * 0.5 - 0.38),
      0.18,
      axle * specification.wheelbase * 0.5,
    );
    const lowerMount = new THREE.Vector3(
      side * (specification.trackWidth * 0.5 - 0.42),
      -0.18,
      axle * specification.wheelbase * 0.5 + axle * 0.08,
    );
    const shock = addMesh(context, context.unitRodGeometry, context.materials.accent, `${specification.role}-${corner}-shock`, context.wheelLayer);
    const upperArm = addMesh(context, context.unitRodGeometry, context.materials.metal, `${specification.role}-${corner}-upper-arm`, context.wheelLayer);
    const lowerArm = addMesh(context, context.unitRodGeometry, context.materials.metal, `${specification.role}-${corner}-lower-arm`, context.wheelLayer, true, 0.58);
    const shockEnd = restPosition.clone().add(new THREE.Vector3(0, 0.12, 0));
    setRodBetween(shock, upperMount, shockEnd, 0.048);
    setRodBetween(upperArm, upperMount, restPosition, 0.035);
    setRodBetween(lowerArm, lowerMount, restPosition, 0.043);

    const dustSocket = new THREE.Object3D();
    dustSocket.name = `${specification.role}-${corner}-surface-fx-socket`;
    dustSocket.position.set(0, -specification.wheelRadius * 0.92, -specification.wheelRadius * 0.55);
    wheelRoot.add(dustSocket);
    context.dustSockets.push(dustSocket);

    return {
      corner,
      stateIndex,
      root: wheelRoot,
      steeringPivot,
      spinPivot,
      shock,
      upperArm,
      lowerArm,
      restPosition,
      upperMount,
      lowerMount,
    };
  });
}

function createSpareWheel(context: BuildContext, position: THREE.Vector3, scale = 0.86): THREE.Group {
  const specification = context.specification;
  const group = new THREE.Group();
  group.name = `${specification.role}-spare-wheel`;
  group.position.copy(position);
  const tireGeometry = new THREE.TorusGeometry(
    specification.wheelRadius * 0.74 * scale,
    specification.wheelRadius * 0.24 * scale,
    7,
    16,
  );
  const hubGeometry = new THREE.CylinderGeometry(0.17 * scale, 0.17 * scale, 0.22, 8, 1);
  const tire = addMesh(context, tireGeometry, context.materials.rubber, `${specification.role}-spare-tire`, group, true, 0.84);
  tire.rotation.z = 0;
  const hub = addMesh(context, hubGeometry, context.materials.secondary, `${specification.role}-spare-hub`, group);
  hub.rotation.x = Math.PI * 0.5;
  context.body.add(group);
  return group;
}

function buildPlayerBody(context: BuildContext): void {
  const lowerHull = createHullGeometry([
    { z: -1.76, lowerWidth: 0.63, shoulderWidth: 0.75, roofWidth: 0.61, bottom: -0.32, shoulder: 0.18, top: 0.38 },
    { z: -1.24, lowerWidth: 0.78, shoulderWidth: 0.88, roofWidth: 0.73, bottom: -0.34, shoulder: 0.28, top: 0.48 },
    { z: 0.76, lowerWidth: 0.8, shoulderWidth: 0.9, roofWidth: 0.7, bottom: -0.34, shoulder: 0.29, top: 0.48 },
    { z: 1.48, lowerWidth: 0.67, shoulderWidth: 0.79, roofWidth: 0.47, bottom: -0.29, shoulder: 0.25, top: 0.42 },
    { z: 1.78, lowerWidth: 0.46, shoulderWidth: 0.56, roofWidth: 0.3, bottom: -0.22, shoulder: 0.17, top: 0.31 },
  ]);
  const bodyShell = addMesh(context, lowerHull, context.materials.paint, 'player-sculpted-lower-hull', context.body, true, 1.05);
  context.damagePanels.push(bodyShell);

  const cabin = createHullGeometry([
    { z: -1.1, lowerWidth: 0.67, shoulderWidth: 0.67, roofWidth: 0.53, bottom: 0.4, shoulder: 1.02, top: 1.18 },
    { z: 0.52, lowerWidth: 0.7, shoulderWidth: 0.62, roofWidth: 0.5, bottom: 0.4, shoulder: 1.07, top: 1.21 },
    { z: 0.94, lowerWidth: 0.58, shoulderWidth: 0.48, roofWidth: 0.39, bottom: 0.42, shoulder: 0.91, top: 1.07 },
  ]);
  addMesh(context, cabin, context.materials.glass, 'player-faceted-cabin', context.body, true, 0.92);
  const roof = createHullGeometry([
    { z: -1.18, lowerWidth: 0.51, shoulderWidth: 0.58, roofWidth: 0.49, bottom: 1.14, shoulder: 1.24, top: 1.3 },
    { z: 0.58, lowerWidth: 0.51, shoulderWidth: 0.58, roofWidth: 0.48, bottom: 1.16, shoulder: 1.26, top: 1.31 },
  ]);
  addMesh(context, roof, context.materials.secondary, 'player-floating-roof', context.body, true, 0.83);

  const windowPoints: Array<readonly [number, number]> = [
    [-0.92, 0.53], [0.54, 0.53], [0.77, 0.96], [0.42, 1.08], [-0.82, 1.03],
  ];
  addSideWindows(context, windowPoints, 0.705);
  const intake = createHullGeometry([
    { z: -0.2, lowerWidth: 0.16, shoulderWidth: 0.2, roofWidth: 0.1, bottom: 1.3, shoulder: 1.42, top: 1.46 },
    { z: 0.34, lowerWidth: 0.2, shoulderWidth: 0.25, roofWidth: 0.13, bottom: 1.3, shoulder: 1.45, top: 1.49 },
    { z: 0.55, lowerWidth: 0.11, shoulderWidth: 0.13, roofWidth: 0.06, bottom: 1.3, shoulder: 1.37, top: 1.4 },
  ]);
  addMesh(context, intake, context.materials.accent, 'player-roof-ram-intake', context.body, true, 0.76);

  addStaticFrame(context, [
    new THREE.Vector3(-0.72, -0.18, 1.88), new THREE.Vector3(-0.78, 0.08, 1.78),
    new THREE.Vector3(0.78, 0.08, 1.78), new THREE.Vector3(0.72, -0.18, 1.88),
  ], 0.055, context.materials.trim, 'player-front-protective-hoop');
  addStaticFrame(context, [
    new THREE.Vector3(-0.58, 1.3, -1.04), new THREE.Vector3(-0.59, 1.39, 0.55),
    new THREE.Vector3(0.59, 1.39, 0.55), new THREE.Vector3(0.58, 1.3, -1.04),
  ], 0.032, context.materials.trim, 'player-roof-rails', true);
  const skid = createHullGeometry([
    { z: 0.92, lowerWidth: 0.48, shoulderWidth: 0.54, roofWidth: 0.42, bottom: -0.38, shoulder: -0.28, top: -0.2 },
    { z: 1.81, lowerWidth: 0.35, shoulderWidth: 0.43, roofWidth: 0.28, bottom: -0.29, shoulder: -0.2, top: -0.13 },
  ]);
  addMesh(context, skid, context.materials.metal, 'player-front-skid-plate', context.body, true, 0.7);
  createSpareWheel(context, new THREE.Vector3(0, 0.52, -1.87), 0.82);
  addWheelArches(context, 1.05);
  addSideLivery(context, 0.38, -0.05, 1.04);
  addLightsAndExhaust(context, 1.79, -1.79, context.specification.bodyWidth);
  addDirtSkirts(context, 2.55);
  addDriverSilhouette(context, new THREE.Vector3(-0.18, 0.69, 0.02));
}

function buildAggressiveBody(context: BuildContext): void {
  const lowerHull = createHullGeometry([
    { z: -2.2, lowerWidth: 0.84, shoulderWidth: 0.98, roofWidth: 0.82, bottom: -0.38, shoulder: 0.18, top: 0.42 },
    { z: -0.55, lowerWidth: 0.91, shoulderWidth: 1.04, roofWidth: 0.87, bottom: -0.39, shoulder: 0.27, top: 0.48 },
    { z: 1.3, lowerWidth: 0.92, shoulderWidth: 1.03, roofWidth: 0.73, bottom: -0.4, shoulder: 0.34, top: 0.55 },
    { z: 2.02, lowerWidth: 0.74, shoulderWidth: 0.87, roofWidth: 0.48, bottom: -0.32, shoulder: 0.3, top: 0.5 },
    { z: 2.25, lowerWidth: 0.56, shoulderWidth: 0.68, roofWidth: 0.3, bottom: -0.23, shoulder: 0.19, top: 0.36 },
  ]);
  const bodyShell = addMesh(context, lowerHull, context.materials.paint, 'aggressive-muscular-lower-hull', context.body, true, 1.1);
  context.damagePanels.push(bodyShell);
  const cab = createHullGeometry([
    { z: -0.4, lowerWidth: 0.76, shoulderWidth: 0.72, roofWidth: 0.59, bottom: 0.42, shoulder: 1.08, top: 1.28 },
    { z: 0.86, lowerWidth: 0.79, shoulderWidth: 0.67, roofWidth: 0.54, bottom: 0.45, shoulder: 1.12, top: 1.31 },
    { z: 1.17, lowerWidth: 0.65, shoulderWidth: 0.53, roofWidth: 0.43, bottom: 0.48, shoulder: 0.98, top: 1.14 },
  ]);
  addMesh(context, cab, context.materials.glass, 'aggressive-forward-cab', context.body, true, 0.95);
  const roof = createHullGeometry([
    { z: -0.47, lowerWidth: 0.59, shoulderWidth: 0.66, roofWidth: 0.54, bottom: 1.24, shoulder: 1.34, top: 1.4 },
    { z: 0.88, lowerWidth: 0.56, shoulderWidth: 0.64, roofWidth: 0.52, bottom: 1.27, shoulder: 1.37, top: 1.43 },
  ]);
  addMesh(context, roof, context.materials.secondary, 'aggressive-armored-roof', context.body, true, 0.85);

  const hoodBlister = createHullGeometry([
    { z: 0.98, lowerWidth: 0.24, shoulderWidth: 0.3, roofWidth: 0.17, bottom: 0.52, shoulder: 0.69, top: 0.76 },
    { z: 1.82, lowerWidth: 0.29, shoulderWidth: 0.36, roofWidth: 0.19, bottom: 0.44, shoulder: 0.66, top: 0.75 },
    { z: 2.05, lowerWidth: 0.17, shoulderWidth: 0.22, roofWidth: 0.08, bottom: 0.4, shoulder: 0.56, top: 0.61 },
  ]);
  const hood = addMesh(context, hoodBlister, context.materials.secondary, 'aggressive-hood-power-blister', context.body, true, 0.78);
  context.damagePanels.push(hood);

  const bedFloor = new THREE.BoxGeometry(1.52, 0.16, 1.58, 1, 1, 3);
  const bed = addMesh(context, bedFloor, context.materials.trim, 'aggressive-pickup-bed', context.body, true, 0.78);
  bed.position.set(0, 0.24, -1.35);
  for (const side of [-1, 1] as const) {
    const railPoints = [
      new THREE.Vector3(side * 0.86, 0.42, -2.13),
      new THREE.Vector3(side * 0.94, 0.76, -1.9),
      new THREE.Vector3(side * 0.94, 0.76, -0.63),
      new THREE.Vector3(side * 0.82, 0.48, -0.51),
    ];
    addStaticFrame(context, railPoints, 0.052, context.materials.metal, `aggressive-bed-rail-${side}`);
  }

  addStaticFrame(context, [
    new THREE.Vector3(-0.88, -0.2, 2.37), new THREE.Vector3(-1.0, 0.18, 2.22),
    new THREE.Vector3(-0.72, 0.52, 2.13), new THREE.Vector3(0.72, 0.52, 2.13),
    new THREE.Vector3(1.0, 0.18, 2.22), new THREE.Vector3(0.88, -0.2, 2.37),
  ], 0.07, context.materials.trim, 'aggressive-bull-bar');
  addStaticFrame(context, [
    new THREE.Vector3(-0.68, 0.5, -0.5), new THREE.Vector3(-0.68, 1.48, -0.43),
    new THREE.Vector3(0.68, 1.48, -0.43), new THREE.Vector3(0.68, 0.5, -0.5),
  ], 0.055, context.materials.trim, 'aggressive-cab-back-hoop');
  createSpareWheel(context, new THREE.Vector3(0, 0.62, -1.45), 0.9).rotation.x = Math.PI * 0.5;
  addWheelArches(context, 1.3);
  addSideWindows(context, [[-0.32, 0.56], [0.83, 0.56], [1.03, 1.02], [0.72, 1.16], [-0.3, 1.08]], 0.79);
  addSideLivery(context, 0.38, 0.32, 1.12);
  addLightsAndExhaust(context, 2.26, -2.2, context.specification.bodyWidth);
  addDirtSkirts(context, 3.08, -0.22);
  addDriverSilhouette(context, new THREE.Vector3(-0.2, 0.72, 0.39));
}

function buildCleanBody(context: BuildContext): void {
  const lowerHull = createHullGeometry([
    { z: -2.3, lowerWidth: 0.68, shoulderWidth: 0.8, roofWidth: 0.68, bottom: -0.3, shoulder: 0.18, top: 0.4 },
    { z: -1.82, lowerWidth: 0.77, shoulderWidth: 0.9, roofWidth: 0.76, bottom: -0.34, shoulder: 0.25, top: 0.48 },
    { z: 0.95, lowerWidth: 0.8, shoulderWidth: 0.92, roofWidth: 0.72, bottom: -0.35, shoulder: 0.3, top: 0.51 },
    { z: 1.76, lowerWidth: 0.74, shoulderWidth: 0.85, roofWidth: 0.57, bottom: -0.31, shoulder: 0.27, top: 0.46 },
    { z: 2.31, lowerWidth: 0.48, shoulderWidth: 0.59, roofWidth: 0.34, bottom: -0.22, shoulder: 0.19, top: 0.34 },
  ]);
  const bodyShell = addMesh(context, lowerHull, context.materials.paint, 'clean-streamlined-lower-hull', context.body, true, 1.02);
  context.damagePanels.push(bodyShell);
  const cabin = createHullGeometry([
    { z: -1.76, lowerWidth: 0.68, shoulderWidth: 0.66, roofWidth: 0.53, bottom: 0.42, shoulder: 1.22, top: 1.39 },
    { z: 0.92, lowerWidth: 0.72, shoulderWidth: 0.64, roofWidth: 0.5, bottom: 0.44, shoulder: 1.25, top: 1.42 },
    { z: 1.45, lowerWidth: 0.62, shoulderWidth: 0.49, roofWidth: 0.37, bottom: 0.43, shoulder: 1.02, top: 1.2 },
  ]);
  addMesh(context, cabin, context.materials.glass, 'clean-panoramic-cabin', context.body, true, 0.9);
  const roof = createHullGeometry([
    { z: -1.83, lowerWidth: 0.52, shoulderWidth: 0.58, roofWidth: 0.49, bottom: 1.36, shoulder: 1.48, top: 1.53 },
    { z: 0.98, lowerWidth: 0.5, shoulderWidth: 0.57, roofWidth: 0.47, bottom: 1.39, shoulder: 1.51, top: 1.56 },
  ]);
  addMesh(context, roof, context.materials.secondary, 'clean-long-roof', context.body, true, 0.8);

  addSideWindows(context, [
    [-1.54, 0.53], [0.98, 0.53], [1.28, 1.1], [0.82, 1.3], [-1.43, 1.25],
  ], 0.715);
  for (const z of [-0.65, 0.34]) {
    for (const side of [-1, 1] as const) {
      addRod(
        context,
        new THREE.Vector3(side * 0.724, 0.5, z),
        new THREE.Vector3(side * 0.724, 1.31, z + 0.03),
        0.027,
        context.materials.trim,
        `clean-window-pillar-${side}-${z}`,
      );
    }
  }
  addStaticFrame(context, [
    new THREE.Vector3(-0.58, 1.54, -1.68), new THREE.Vector3(-0.59, 1.64, 0.83),
    new THREE.Vector3(0.59, 1.64, 0.83), new THREE.Vector3(0.58, 1.54, -1.68),
  ], 0.027, context.materials.metal, 'clean-aero-roof-rail', true);
  const roofPod = createHullGeometry([
    { z: -1.15, lowerWidth: 0.25, shoulderWidth: 0.31, roofWidth: 0.22, bottom: 1.54, shoulder: 1.66, top: 1.7 },
    { z: 0.12, lowerWidth: 0.29, shoulderWidth: 0.34, roofWidth: 0.24, bottom: 1.55, shoulder: 1.69, top: 1.73 },
    { z: 0.62, lowerWidth: 0.18, shoulderWidth: 0.24, roofWidth: 0.14, bottom: 1.54, shoulder: 1.64, top: 1.67 },
  ]);
  addMesh(context, roofPod, context.materials.accent, 'clean-roof-navigation-pod', context.body, true, 0.68);
  const runningBoardGeometry = new THREE.BoxGeometry(0.12, 0.1, 2.45, 1, 1, 4);
  for (const side of [-1, 1] as const) {
    const board = addMesh(context, runningBoardGeometry, context.materials.metal, `clean-running-board-${side}`, context.body, true, 0.64);
    board.position.set(side * 0.94, -0.31, -0.12);
  }
  addWheelArches(context, 0.9);
  addSideLivery(context, 0.34, 0.12, 1.18);
  addLightsAndExhaust(context, 2.31, -2.31, context.specification.bodyWidth);
  addDirtSkirts(context, 3.36, -0.18);
  addDriverSilhouette(context, new THREE.Vector3(-0.18, 0.75, 0.35));
}

function buildErraticBody(context: BuildContext): void {
  const centralHull = createHullGeometry([
    { z: -1.48, lowerWidth: 0.49, shoulderWidth: 0.63, roofWidth: 0.45, bottom: -0.38, shoulder: 0.09, top: 0.28 },
    { z: -0.72, lowerWidth: 0.62, shoulderWidth: 0.73, roofWidth: 0.55, bottom: -0.4, shoulder: 0.18, top: 0.37 },
    { z: 0.76, lowerWidth: 0.64, shoulderWidth: 0.74, roofWidth: 0.5, bottom: -0.39, shoulder: 0.21, top: 0.4 },
    { z: 1.42, lowerWidth: 0.44, shoulderWidth: 0.56, roofWidth: 0.3, bottom: -0.3, shoulder: 0.16, top: 0.31 },
    { z: 1.56, lowerWidth: 0.31, shoulderWidth: 0.39, roofWidth: 0.19, bottom: -0.22, shoulder: 0.09, top: 0.22 },
  ]);
  const bodyShell = addMesh(context, centralHull, context.materials.secondary, 'erratic-compact-belly-hull', context.body, true, 1.08);
  context.damagePanels.push(bodyShell);
  const hood = createHullGeometry([
    { z: 0.15, lowerWidth: 0.42, shoulderWidth: 0.48, roofWidth: 0.34, bottom: 0.24, shoulder: 0.52, top: 0.61 },
    { z: 1.32, lowerWidth: 0.38, shoulderWidth: 0.45, roofWidth: 0.26, bottom: 0.2, shoulder: 0.48, top: 0.57 },
    { z: 1.52, lowerWidth: 0.25, shoulderWidth: 0.31, roofWidth: 0.13, bottom: 0.17, shoulder: 0.34, top: 0.4 },
  ]);
  const hoodMesh = addMesh(context, hood, context.materials.paint, 'erratic-angular-hood', context.body, true, 0.92);
  context.damagePanels.push(hoodMesh);

  const cagePointsLeft = [
    new THREE.Vector3(-0.55, 0.25, -0.9), new THREE.Vector3(-0.5, 1.3, -0.62),
    new THREE.Vector3(-0.42, 1.48, 0.28), new THREE.Vector3(-0.5, 0.32, 0.78),
  ];
  const cagePointsRight = cagePointsLeft.map((point) => new THREE.Vector3(-point.x, point.y, point.z));
  addStaticFrame(context, cagePointsLeft, 0.048, context.materials.trim, 'erratic-left-cage');
  addStaticFrame(context, cagePointsRight, 0.048, context.materials.trim, 'erratic-right-cage');
  for (let index = 0; index < cagePointsLeft.length; index += 1) {
    addRod(context, cagePointsLeft[index], cagePointsRight[index], 0.043, context.materials.trim, `erratic-cage-crossbar-${index}`, context.body, true);
  }
  addRod(context, cagePointsLeft[1], cagePointsRight[2], 0.035, context.materials.accent, 'erratic-cage-diagonal-a', context.body, true);
  addRod(context, cagePointsRight[1], cagePointsLeft[2], 0.035, context.materials.accent, 'erratic-cage-diagonal-b', context.body, true);

  const rearEngine = createHullGeometry([
    { z: -1.37, lowerWidth: 0.43, shoulderWidth: 0.53, roofWidth: 0.38, bottom: 0.19, shoulder: 0.55, top: 0.66 },
    { z: -0.68, lowerWidth: 0.49, shoulderWidth: 0.56, roofWidth: 0.4, bottom: 0.18, shoulder: 0.61, top: 0.72 },
  ]);
  addMesh(context, rearEngine, context.materials.metal, 'erratic-exposed-rear-engine', context.body, true, 0.78);
  const finGeometry = new THREE.BoxGeometry(0.05, 0.27, 0.45, 1, 1, 1);
  context.geometries.add(finGeometry);
  const fins = new THREE.InstancedMesh(finGeometry, context.materials.accent, 6);
  fins.name = 'erratic-engine-cooling-fins';
  tempQuaternion.identity();
  tempScale.set(1, 1, 1);
  for (let index = 0; index < 6; index += 1) {
    const side = index < 3 ? -1 : 1;
    const finIndex = index % 3;
    tempPosition.set(side * (0.29 + finIndex * 0.09), 0.56, -1.04);
    tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
    fins.setMatrixAt(index, tempMatrix);
  }
  fins.instanceMatrix.needsUpdate = true;
  context.body.add(fins);
  const skid = createHullGeometry([
    { z: -1.5, lowerWidth: 0.48, shoulderWidth: 0.53, roofWidth: 0.38, bottom: -0.48, shoulder: -0.37, top: -0.31 },
    { z: 1.5, lowerWidth: 0.42, shoulderWidth: 0.49, roofWidth: 0.34, bottom: -0.48, shoulder: -0.36, top: -0.3 },
  ]);
  addMesh(context, skid, context.materials.metal, 'erratic-full-length-skid', context.body, true, 0.72);
  addWheelArches(context, 0.75);
  addSideLivery(context, 0.22, -0.02, 0.86);
  addLightsAndExhaust(context, 1.57, -1.51, context.specification.bodyWidth);
  addDirtSkirts(context, 1.72, -0.16);
  addDriverSilhouette(context, new THREE.Vector3(-0.12, 0.62, -0.02), true);
}

function countTriangles(geometry: THREE.BufferGeometry): number {
  if (geometry.index) return geometry.index.count / 3;
  const position = geometry.getAttribute('position');
  return position ? position.count / 3 : 0;
}

function buildContext(
  role: VehicleVisualRole,
  options: VehicleVisualOptions,
): {
  context: BuildContext;
  ownsMaterials: boolean;
  ownsOutlines: boolean;
} {
  const specification = SPECS[role];
  const ownsMaterials = options.materials === undefined;
  const ownsOutlines = options.outlines === undefined;
  const materialLibrary = options.materials ?? new ToonMaterialLibrary();
  const outlines = options.outlines ?? new OutlineRegistry({ thicknessPx: 1.3 });
  const root = new THREE.Group();
  root.name = `${role}-vehicle-visual-root`;
  root.userData.forwardAxis = '+Z';
  root.userData.vehicleRole = role;
  const body = new THREE.Group();
  body.name = `${role}-authored-body`;
  const wheelLayer = new THREE.Group();
  wheelLayer.name = `${role}-wheel-and-suspension-layer`;
  root.add(body, wheelLayer);
  const geometries = new Set<THREE.BufferGeometry>();
  const unitRodGeometry = new THREE.CylinderGeometry(1, 1, 1, 7, 1, false);
  geometries.add(unitRodGeometry);
  return {
    ownsMaterials,
    ownsOutlines,
    context: {
      specification,
      root,
      body,
      wheelLayer,
      materials: createVehicleMaterials(materialLibrary, specification),
      materialLibrary,
      outlines,
      geometries,
      textures: new Set<THREE.Texture>(),
      outlineMeshes: [],
      dirtMeshes: [],
      brakeLights: [],
      exhaustFlares: [],
      exhaustSockets: [],
      dustSockets: [],
      damagePanels: [],
      castShadow: options.castShadow ?? true,
      outlineThickness: options.outlineThickness ?? 1,
      unitRodGeometry,
    },
  };
}

export class VehicleVisuals {
  readonly root: THREE.Group;
  readonly body: THREE.Group;
  readonly wheels: readonly VehicleWheelVisual[];
  readonly specification: VehicleVisualSpecification;
  readonly collisionProxy: THREE.Mesh;
  readonly exhaustSockets: readonly THREE.Object3D[];
  readonly dustSockets: readonly THREE.Object3D[];
  readonly outlines: OutlineRegistry;
  readonly stateHooks: VehicleVisualStateHooks = { dirt: 0, brake: 0, exhaust: 0, damage: 0 };

  private readonly context: BuildContext;
  private readonly internalWheels: readonly InternalWheelVisual[];
  private readonly ownsMaterials: boolean;
  private readonly ownsOutlines: boolean;
  private elapsed = 0;
  private disposed = false;

  constructor(role: VehicleVisualRole, options: VehicleVisualOptions = {}) {
    const built = buildContext(role, options);
    this.context = built.context;
    this.ownsMaterials = built.ownsMaterials;
    this.ownsOutlines = built.ownsOutlines;
    this.root = this.context.root;
    this.body = this.context.body;
    this.specification = this.context.specification;
    this.outlines = this.context.outlines;
    this.internalWheels = createWheelVisuals(this.context);
    this.wheels = this.internalWheels;

    switch (role) {
      case 'player': buildPlayerBody(this.context); break;
      case 'aggressive': buildAggressiveBody(this.context); break;
      case 'clean': buildCleanBody(this.context); break;
      case 'erratic': buildErraticBody(this.context); break;
    }
    this.collisionProxy = addCollisionProxy(this.context);
    this.exhaustSockets = this.context.exhaustSockets;
    this.dustSockets = this.context.dustSockets;
  }

  sync(state: VehicleState, deltaTime = 1 / 60): void {
    this.elapsed += Math.max(0, deltaTime);
    this.root.position.copy(state.position);
    this.root.quaternion.copy(state.quaternion);
    for (const wheel of this.internalWheels) {
      const wheelState = state.wheelStates[wheel.stateIndex];
      this.syncWheel(wheel, wheelState);
    }

    let brakeForce = 0;
    let slip = 0;
    for (const wheelState of state.wheelStates) {
      brakeForce = Math.max(brakeForce, Math.abs(wheelState.brakeForce));
      slip += Math.abs(wheelState.longitudinalSlip) + Math.abs(wheelState.lateralSlip);
    }
    this.setBrake(1 - Math.exp(-brakeForce * 0.0015));
    this.setExhaust(THREE.MathUtils.clamp(state.rpm / 7200, 0, 1));
    this.setDamage(state.damage);
    this.updateDirt(state.currentSurface, slip, deltaTime);

    const impact = THREE.MathUtils.clamp(state.impactForce * 0.00025, 0, 0.035);
    this.body.position.y = impact * Math.sin(this.elapsed * 95);
  }

  setBrake(amount: number): void {
    const value = THREE.MathUtils.clamp(amount, 0, 1);
    this.stateHooks.brake = value;
    this.context.materials.brake.setEmission('#ff271b', 0.12 + value * 1.7);
    for (const light of this.context.brakeLights) light.scale.setScalar(1 + value * 0.08);
  }

  setExhaust(amount: number): void {
    const value = THREE.MathUtils.clamp(amount, 0, 1);
    this.stateHooks.exhaust = value;
    this.context.materials.exhaust.setEmission('#ff8b2e', 0.2 + value * 1.1);
    const pulse = 0.82 + Math.sin(this.elapsed * (18 + value * 22)) * 0.18;
    for (const flare of this.context.exhaustFlares) {
      flare.visible = value > 0.16;
      flare.scale.set(0.65 + value * 0.45, 0.65 + value * 0.45, (0.45 + value) * pulse);
    }
  }

  setDirt(amount: number): void {
    const value = THREE.MathUtils.clamp(amount, 0, 1);
    this.stateHooks.dirt = value;
    this.context.materials.dirt.setOpacity(value * 0.78);
    for (const dirt of this.context.dirtMeshes) dirt.visible = value > 0.012;
  }

  setDamage(amount: number): void {
    const value = THREE.MathUtils.clamp(amount, 0, 1);
    this.stateHooks.damage = value;
    this.context.materials.paint.setStateTint('#3f2b29', value * 0.28);
    this.context.materials.secondary.setStateTint('#263b3a', value * 0.18);
    this.context.damagePanels.forEach((panel, index) => {
      const direction = index % 2 === 0 ? 1 : -1;
      panel.rotation.z = direction * value * 0.012;
      panel.rotation.x = direction * value * 0.008;
    });
  }

  setOutlineViewport(width: number, height: number): void {
    this.outlines.setViewport(width, height);
  }

  getDiagnostics(): VehicleVisualDiagnostics {
    const materials = new Set<THREE.Material>();
    let meshes = 0;
    let instancedMeshes = 0;
    let triangles = 0;
    this.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.isNprOutline || object.userData.isCollisionProxy) return;
      meshes += 1;
      if (object instanceof THREE.InstancedMesh) instancedMeshes += 1;
      if (Array.isArray(object.material)) object.material.forEach((material) => materials.add(material));
      else materials.add(object.material);
      const multiplier = object instanceof THREE.InstancedMesh ? object.count : 1;
      triangles += countTriangles(object.geometry) * multiplier;
    });
    return {
      meshes,
      instancedMeshes,
      geometries: this.context.geometries.size,
      materials: materials.size,
      textures: this.context.textures.size,
      triangles: Math.round(triangles),
      hasCollisionProxy: true,
      outlinedMeshes: this.context.outlineMeshes.length,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeFromParent();
    if (this.ownsOutlines) this.outlines.dispose();
    for (const geometry of this.context.geometries) geometry.dispose();
    for (const texture of this.context.textures) texture.dispose();
    const proxyMaterial = this.collisionProxy.material;
    if (Array.isArray(proxyMaterial)) proxyMaterial.forEach((material) => material.dispose());
    else proxyMaterial.dispose();
    if (this.ownsMaterials) this.context.materialLibrary.dispose();
  }

  private syncWheel(wheel: InternalWheelVisual, state: WheelState | undefined): void {
    if (state) {
      wheel.root.position.copy(state.localPosition);
      wheel.steeringPivot.rotation.y = wheel.corner.startsWith('front') ? state.steeringAngle : 0;
      wheel.spinPivot.rotation.x = state.rotation;
    } else {
      wheel.root.position.copy(wheel.restPosition);
      wheel.steeringPivot.rotation.y = 0;
    }
    const hub = wheel.root.position;
    tempPosition.copy(hub).y += 0.12;
    setRodBetween(wheel.shock, wheel.upperMount, tempPosition, 0.048);
    setRodBetween(wheel.upperArm, wheel.upperMount, hub, 0.035);
    setRodBetween(wheel.lowerArm, wheel.lowerMount, hub, 0.043);
  }

  private updateDirt(surface: SurfaceType, slip: number, deltaTime: number): void {
    let target = this.stateHooks.dirt;
    if (surface === 'mud') target += (0.05 + slip * 0.003) * deltaTime;
    else if (surface === 'sand' || surface === 'gravel') target += 0.005 * deltaTime;
    else if (surface === 'water') target -= 0.18 * deltaTime;
    else target -= 0.004 * deltaTime;
    this.setDirt(target);
  }
}

export function createVehicleVisuals(
  role: VehicleVisualRole,
  options: VehicleVisualOptions = {},
): VehicleVisuals {
  return new VehicleVisuals(role, options);
}

export function syncVehicleVisuals(
  visuals: VehicleVisuals,
  state: VehicleState,
  deltaTime = 1 / 60,
): void {
  visuals.sync(state, deltaTime);
}

export function getVehicleVisualSpecification(role: VehicleVisualRole): VehicleVisualSpecification {
  return SPECS[role];
}
