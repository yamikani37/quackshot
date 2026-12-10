// Camera access: getUserMedia, device list, switching, and 320x240 detection frames.
import { load, save } from './storage';
import type { DetectionFrame } from './types';

export type CameraErrorCode = 'denied' | 'none' | 'in-use' | 'insecure' | 'unknown';

export class CameraError extends Error {
  code: CameraErrorCode;
  constructor(code: CameraErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'CameraError';
    this.code = code;
  }
}

const W = 320;
const H = 240;

interface SavedCamera { deviceId?: string; facingMode?: 'user' | 'environment' }

function mapError(e: unknown): CameraError {
  const name = (e as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return new CameraError('denied');
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return new CameraError('none');
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError') return new CameraError('in-use');
  return new CameraError('unknown', String(e));
}

export class Camera {
  video: HTMLVideoElement = document.createElement('video');
  /** True when the preview is flipped (front/user-facing cameras). */
  mirrored = false;
  /** deviceId when known, otherwise the facingMode string. Used to key calibrations. */
  deviceKey = '';
  deviceId = '';
  facingMode: 'user' | 'environment' = 'environment';

  private stream: MediaStream | null = null;
  private canvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  private ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

  constructor() {
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.playsInline = true; // required for iOS Safari
    this.video.setAttribute('playsinline', '');
    // Browsers pause a <video> whenever it's removed from the page, and screens
    // move this element around. Without this the camera freezes on one frame.
    this.video.addEventListener('pause', () => {
      if (this.stream?.active) void this.video.play().catch(() => {});
    });
  }

  async start(opts: { deviceId?: string; facingMode?: 'user' | 'environment' } = {}): Promise<void> {
    this.stop(); // switching cameras: release the old one first, no reload
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new CameraError('insecure');

    // Explicit options win; otherwise reuse the remembered camera; otherwise the back camera.
    const saved = load<SavedCamera>('camera', {});
    const explicit = opts.deviceId || opts.facingMode;
    const deviceId = explicit ? opts.deviceId : saved.deviceId;
    const wantFacing = opts.facingMode ?? (explicit ? undefined : saved.facingMode) ?? 'environment';

    const base = { width: { ideal: 640 }, height: { ideal: 480 } };
    const video: MediaTrackConstraints = deviceId
      ? { ...base, deviceId: { exact: deviceId } }
      : { ...base, facingMode: { ideal: wantFacing } };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (e) {
      // A remembered device may have been unplugged: fall back to facingMode once.
      if (deviceId && (e as { name?: string }).name === 'OverconstrainedError') {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { ...base, facingMode: { ideal: wantFacing } }, audio: false });
        } catch (e2) { throw mapError(e2); }
      } else throw mapError(e);
    }

    this.stream = stream;
    this.video.srcObject = stream;
    try { await this.video.play(); } catch { /* autoplay quirks: the stream still runs */ }

    const track = stream.getVideoTracks()[0];
    const s = track?.getSettings() ?? {};
    this.deviceId = s.deviceId ?? deviceId ?? '';
    const reported = s.facingMode as 'user' | 'environment' | undefined;
    const label = (track?.label ?? '').toLowerCase();

    // Mirror only user-facing cameras. Desktop webcams report no facingMode: treat as user-facing.
    if (reported === 'user') this.mirrored = true;
    else if (reported === 'environment') this.mirrored = false;
    else if (/front|facetime|user/.test(label)) this.mirrored = true;
    else if (/back|rear|environment/.test(label)) this.mirrored = false;
    else if (!deviceId && !opts.deviceId && opts.facingMode === 'environment') this.mirrored = false;
    else this.mirrored = true;

    this.facingMode = this.mirrored ? 'user' : 'environment';
    this.deviceKey = this.deviceId || this.facingMode;
    save('camera', { deviceId: this.deviceId || undefined, facingMode: this.facingMode } satisfies SavedCamera);
  }

  stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  async listDevices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'videoinput');
  }

  /** Draw the current video frame into the shared 320x240 canvas, as the player sees it. */
  grabFrame(): DetectionFrame | null {
    const v = this.video;
    if (!this.stream || v.readyState < 2 || !v.videoWidth) return null;
    if (!this.canvas || !this.ctx) {
      if (typeof OffscreenCanvas !== 'undefined') {
        this.canvas = new OffscreenCanvas(W, H);
        this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      } else {
        const c = document.createElement('canvas');
        c.width = W; c.height = H;
        this.canvas = c;
        this.ctx = c.getContext('2d', { willReadFrequently: true });
      }
      if (!this.ctx) return null;
    }
    const ctx = this.ctx;
    if (this.mirrored) {
      // Flip horizontally so x=0 is the left of the mirrored preview.
      ctx.setTransform(-1, 0, 0, 1, W, 0);
      ctx.drawImage(v, 0, 0, W, H);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } else {
      ctx.drawImage(v, 0, 0, W, H);
    }
    return { canvas: this.canvas, ctx, image: ctx.getImageData(0, 0, W, H), width: W, height: H, t: performance.now() };
  }
}
