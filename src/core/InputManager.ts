import type { ControlIntent } from '../types/contracts';

const ZERO_INTENT: ControlIntent = {
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
  recover: false,
};

const STICK_DEADZONE = 0.16;
const TRIGGER_DEADZONE = 0.06;
const BUTTON_EDGE_THRESHOLD = 0.55;

const GAMEPAD_BUTTON = {
  south: 0,
  east: 1,
  west: 2,
  north: 3,
  leftShoulder: 4,
  rightShoulder: 5,
  leftTrigger: 6,
  rightTrigger: 7,
  start: 9,
  rightStick: 11,
  dpadLeft: 14,
  dpadRight: 15,
} as const;

type GamepadEdgeAction = 'GamepadRecover' | 'GamepadCamera' | 'GamepadPause' | 'GamepadConfirm';

// Standard layout: South/RT throttle, West/LT brake, East handbrake,
// North/LB camera, RB/R3 recover, Start pause, and South confirm.
const GAMEPAD_EDGE_BINDINGS: ReadonlyArray<readonly [number, GamepadEdgeAction]> = [
  [GAMEPAD_BUTTON.south, 'GamepadConfirm'],
  [GAMEPAD_BUTTON.north, 'GamepadCamera'],
  [GAMEPAD_BUTTON.leftShoulder, 'GamepadCamera'],
  [GAMEPAD_BUTTON.rightShoulder, 'GamepadRecover'],
  [GAMEPAD_BUTTON.rightStick, 'GamepadRecover'],
  [GAMEPAD_BUTTON.start, 'GamepadPause'],
];

export class InputManager {
  private readonly keys = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly gamepadPrevious = new Uint8Array(20);
  private gamepadIndex = -1;

  private readonly keyDown = (event: KeyboardEvent): void => {
    if (!this.keys.has(event.code)) this.pressed.add(event.code);
    this.keys.add(event.code);
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) {
      event.preventDefault();
    }
  };

  private readonly keyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private readonly blur = (): void => {
    this.keys.clear();
    this.pressed.clear();
  };

  private readonly gamepadConnected = (event: GamepadEvent): void => {
    this.selectGamepad(event.gamepad.index);
  };

  private readonly gamepadDisconnected = (event: GamepadEvent): void => {
    if (event.gamepad.index !== this.gamepadIndex) return;
    this.gamepadIndex = -1;
    this.gamepadPrevious.fill(0);
  };

  constructor() {
    window.addEventListener('keydown', this.keyDown, { passive: false });
    window.addEventListener('keyup', this.keyUp);
    window.addEventListener('blur', this.blur);
    window.addEventListener('gamepadconnected', this.gamepadConnected);
    window.addEventListener('gamepaddisconnected', this.gamepadDisconnected);
  }

  sample(target: ControlIntent = { ...ZERO_INTENT }): ControlIntent {
    const gamepad = this.resolveGamepad();
    this.pollGamepadEdges(gamepad);
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    const forward = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const reverse = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    // The vehicle is authored forward on +Z, so negative yaw is its visible right turn.
    const keyboardSteer = (left ? 1 : 0) - (right ? 1 : 0);
    const stickSteer = -applySignedDeadzone(gamepad?.axes[0] ?? 0, STICK_DEADZONE);
    const dpadSteer = gamepad
      ? (isButtonDown(gamepad, GAMEPAD_BUTTON.dpadLeft) ? 1 : 0)
        - (isButtonDown(gamepad, GAMEPAD_BUTTON.dpadRight) ? 1 : 0)
      : 0;
    const gamepadSteer = Math.abs(stickSteer) >= Math.abs(dpadSteer) ? stickSteer : dpadSteer;
    const triggerThrottle = applyUnsignedDeadzone(
      getButtonValue(gamepad, GAMEPAD_BUTTON.rightTrigger),
      TRIGGER_DEADZONE,
    );
    const triggerBrake = applyUnsignedDeadzone(
      getButtonValue(gamepad, GAMEPAD_BUTTON.leftTrigger),
      TRIGGER_DEADZONE,
    );
    const faceThrottle = getButtonValue(gamepad, GAMEPAD_BUTTON.south);
    const faceBrake = getButtonValue(gamepad, GAMEPAD_BUTTON.west);

    target.throttle = Math.max(forward ? 1 : 0, triggerThrottle, faceThrottle);
    target.brake = Math.max(reverse ? 1 : 0, triggerBrake, faceBrake);
    target.steer = keyboardSteer !== 0 ? keyboardSteer : gamepadSteer;
    target.handbrake = this.keys.has('Space') || isButtonDown(gamepad, GAMEPAD_BUTTON.east);
    target.recover = this.consume('KeyR') || this.consume('GamepadRecover');
    return target;
  }

  consume(code: string): boolean {
    const value = this.pressed.has(code);
    this.pressed.delete(code);
    return value;
  }

  isDown(code: string): boolean {
    return this.keys.has(code);
  }

  consumeCamera(): boolean {
    return this.consume('KeyC') || this.consume('GamepadCamera');
  }

  consumePause(): boolean {
    return this.consume('Escape') || this.consume('GamepadPause');
  }

  consumeConfirm(): boolean {
    return this.consume('Enter') || this.consume('GamepadConfirm');
  }

  dispose(): void {
    window.removeEventListener('keydown', this.keyDown);
    window.removeEventListener('keyup', this.keyUp);
    window.removeEventListener('blur', this.blur);
    window.removeEventListener('gamepadconnected', this.gamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.gamepadDisconnected);
    this.keys.clear();
    this.pressed.clear();
    this.gamepadPrevious.fill(0);
    this.gamepadIndex = -1;
  }

  private pollGamepadEdges(gamepad: Gamepad | null): void {
    if (!gamepad) {
      this.gamepadPrevious.fill(0);
      return;
    }
    for (const [index, action] of GAMEPAD_EDGE_BINDINGS) {
      const current = isButtonDown(gamepad, index) ? 1 : 0;
      if (current === 1 && this.gamepadPrevious[index] === 0) this.pressed.add(action);
      this.gamepadPrevious[index] = current;
    }
  }

  private resolveGamepad(): Gamepad | null {
    const gamepads = navigator.getGamepads();
    if (this.gamepadIndex >= 0) {
      const selected = gamepads[this.gamepadIndex];
      if (selected?.connected) return selected;
      this.gamepadIndex = -1;
      this.gamepadPrevious.fill(0);
    }
    for (let index = 0; index < gamepads.length; index += 1) {
      if (!gamepads[index]?.connected) continue;
      this.selectGamepad(index);
      return gamepads[index];
    }
    return null;
  }

  private selectGamepad(index: number): void {
    if (this.gamepadIndex === index) return;
    this.gamepadIndex = index;
    this.gamepadPrevious.fill(0);
  }
}

function getButtonValue(gamepad: Gamepad | null, index: number): number {
  const button = gamepad?.buttons[index];
  if (!button) return 0;
  const value = Number.isFinite(button.value) ? clamp(button.value, 0, 1) : 0;
  return value > 0 ? value : button.pressed ? 1 : 0;
}

function isButtonDown(gamepad: Gamepad | null, index: number): boolean {
  const button = gamepad?.buttons[index];
  if (!button) return false;
  return button.pressed || getButtonValue(gamepad, index) >= BUTTON_EDGE_THRESHOLD;
}

function applySignedDeadzone(value: number, deadzone: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = clamp(value, -1, 1);
  const magnitude = Math.abs(clamped);
  if (magnitude <= deadzone) return 0;
  return Math.sign(clamped) * (magnitude - deadzone) / (1 - deadzone);
}

function applyUnsignedDeadzone(value: number, deadzone: number): number {
  const clamped = clamp(value, 0, 1);
  if (clamped <= deadzone) return 0;
  return (clamped - deadzone) / (1 - deadzone);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
