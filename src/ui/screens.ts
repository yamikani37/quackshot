// Start/setup screens, camera error panels and the in-game HUD.
import { Camera, CameraError, type CameraErrorCode } from '../camera';
import { saveSettings } from '../storage';
import type { GameModeId, Settings } from '../types';

function div(cls: string, html = ''): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = html;
  return d;
}

const ERRORS: Record<CameraErrorCode, { title: string; body: string; retry: string }> = {
  denied: {
    title: 'Camera is blocked',
    body: 'Quack Duck needs your camera to see the ducks. Allow camera access in the address bar (the camera or lock icon), then try again. Nothing is recorded or uploaded.',
    retry: 'Try again',
  },
  none: {
    title: 'No camera found',
    body: 'We could not find a camera. Plug one in, or open this page on your phone, then try again.',
    retry: 'Look again',
  },
  'in-use': {
    title: 'Camera is busy',
    body: 'Another app or tab is using the camera. Close it (video calls are the usual culprit) and try again.',
    retry: 'Try again',
  },
  insecure: {
    title: 'Needs a secure connection',
    body: 'Browsers only allow camera access on HTTPS pages (or localhost). Open this game with an https:// address and it will work.',
    retry: 'Reload',
  },
  unknown: {
    title: 'Something went wrong',
    body: 'The camera did not start. Check that it is connected and not in use, then try again.',
    retry: 'Try again',
  },
};

export function showError(root: HTMLElement, code: CameraErrorCode, retry: () => void): void {
  const e = ERRORS[code];
  const el = div('qd-screen qd-error');
  el.setAttribute('role', 'alert');
  el.innerHTML = `<h2 class="qd-h2"></h2><p class="qd-sub"></p><button class="qd-btn qd-btn-primary"></button>`;
  el.querySelector('h2')!.textContent = e.title;
  el.querySelector('p')!.textContent = e.body;
  const btn = el.querySelector('button')!;
  btn.textContent = e.retry;
  btn.addEventListener('click', () => { el.remove(); retry(); });
  root.appendChild(el);
  btn.focus();
}

export function showSetup(root: HTMLElement, camera: Camera, opts: { onReady: () => void }): Promise<void> {
  return new Promise<void>((resolve) => {
    let el: HTMLElement | null = null;
    const clear = () => { el?.remove(); el = null; };

    const fail = (e: unknown) => {
      clear();
      const code = e instanceof CameraError ? e.code : 'unknown';
      showError(root, code, code === 'insecure' ? () => location.reload() : showStart);
    };

    function showStart() {
      clear();
      el = div('qd-screen qd-start', `
        <div class="qd-logo" aria-hidden="true"><span class="qd-duckie"></span></div>
        <h1 class="qd-title">Quack Duck</h1>
        <p class="qd-sub">Squeeze a real rubber duck and a stick-figure hunter takes the shot. Your camera does the watching.</p>
        <button class="qd-btn qd-btn-primary qd-btn-big" data-start>Start camera</button>
        <p class="qd-fine">Video stays on your device.</p>`);
      root.appendChild(el);
      const btn = el.querySelector<HTMLButtonElement>('[data-start]')!;
      btn.focus();
      // getUserMedia must be called from this click so the browser lets it through.
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Starting...';
        try { await camera.start({}); showPicker(); } catch (e) { fail(e); }
      });
    }

    async function showPicker() {
      clear();
      el = div('qd-screen qd-setup', `
        <h2 class="qd-h2">Point at your ducks</h2>
        <div class="qd-stage-wrap"></div>
        <div class="qd-row">
          <label class="qd-field"><span class="qd-label">Camera</span><select class="qd-select" data-devices></select></label>
          <button class="qd-btn qd-btn-ghost" data-flip>Flip</button>
        </div>
        <button class="qd-btn qd-btn-primary qd-btn-big" data-go>Calibrate ducks</button>`);
      root.appendChild(el);
      const wrap = el.querySelector<HTMLElement>('.qd-stage-wrap')!;
      const select = el.querySelector<HTMLSelectElement>('[data-devices]')!;
      const mirrorClass = () => { camera.video.className = 'qd-video' + (camera.mirrored ? ' qd-mirrored' : ''); };
      mirrorClass();
      wrap.appendChild(camera.video);

      async function fillDevices() {
        const devs = await camera.listDevices(); // labels are only filled in after permission
        select.innerHTML = '';
        devs.forEach((d, i) => {
          const o = document.createElement('option');
          o.value = d.deviceId;
          o.textContent = d.label || `Camera ${i + 1}`;
          select.appendChild(o);
        });
        select.value = camera.deviceId;
        select.disabled = devs.length < 2;
      }
      await fillDevices();

      const restart = async (o: { deviceId?: string; facingMode?: 'user' | 'environment' }) => {
        try { await camera.start(o); mirrorClass(); wrap.appendChild(camera.video); await fillDevices(); } catch (e) { fail(e); }
      };
      select.addEventListener('change', () => restart({ deviceId: select.value }));
      el.querySelector('[data-flip]')!.addEventListener('click', () =>
        restart({ facingMode: camera.facingMode === 'user' ? 'environment' : 'user' }));
      el.querySelector('[data-go]')!.addEventListener('click', () => {
        camera.video.remove();
        clear();
        opts.onReady();
        resolve();
      });
    }

    showStart();
  });
}

// ---------------------------------------------------------------- HUD

const MODES: { id: GameModeId; label: string }[] = [
  { id: 'free', label: 'Free play' },
  { id: 'countdown', label: 'Countdown' },
  { id: 'simon', label: 'Simon Quacks' },
];

export function mountHud(
  root: HTMLElement,
  opts: { settings: Settings; onChange: (s: Settings) => void; onRecalibrate: () => void; onPause: () => void },
): { setScore(n: number): void; destroy(): void } {
  const s: Settings = { ...opts.settings };
  const el = div('qd-hud', `
    <div class="qd-hud-bar">
      <div class="qd-score" aria-live="polite"><span class="qd-label">Hits</span> <b data-score>0</b></div>
      <button class="qd-chip" data-pause aria-label="Pause (Space)">Pause</button>
      <button class="qd-chip" data-mute aria-pressed="false"></button>
      <select class="qd-select qd-select-sm" data-mode aria-label="Game mode"></select>
      <button class="qd-chip" data-gear aria-expanded="false" aria-controls="qd-panel">Settings</button>
    </div>
    <div class="qd-panel" id="qd-panel" hidden>
      <label class="qd-check"><input type="checkbox" data-k="useColor"> Colour tracking</label>
      <label class="qd-check"><input type="checkbox" data-k="useHands"> Hand touch</label>
      <label class="qd-check"><input type="checkbox" data-k="useMic"> Squeak (microphone)</label>
      <label class="qd-slider"><span>Mic sensitivity</span><input type="range" min="0" max="1" step="0.01" data-k="micSensitivity"></label>
      <label class="qd-slider"><span>Motion sensitivity</span><input type="range" min="0" max="1" step="0.01" data-k="motionSensitivity"></label>
      <button class="qd-btn qd-btn-ghost" data-recal>Recalibrate ducks</button>
    </div>`);
  root.appendChild(el);

  const q = <T extends HTMLElement>(sel: string) => el.querySelector<T>(sel)!;
  const scoreEl = q('[data-score]');
  const muteBtn = q<HTMLButtonElement>('[data-mute]');
  const modeSel = q<HTMLSelectElement>('[data-mode]');
  const gear = q<HTMLButtonElement>('[data-gear]');
  const panel = q('.qd-panel');

  for (const m of MODES) modeSel.add(new Option(m.label, m.id));
  modeSel.value = s.mode;

  const paintMute = () => {
    muteBtn.textContent = s.muted ? 'Sound off' : 'Sound on';
    muteBtn.setAttribute('aria-pressed', String(s.muted));
  };
  paintMute();

  const commit = () => { saveSettings(s); opts.onChange({ ...s }); };

  muteBtn.addEventListener('click', () => { s.muted = !s.muted; paintMute(); commit(); });
  modeSel.addEventListener('change', () => { s.mode = modeSel.value as GameModeId; commit(); });
  gear.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    gear.setAttribute('aria-expanded', String(!panel.hidden));
  });
  q('[data-recal]').addEventListener('click', () => opts.onRecalibrate());
  q('[data-pause]').addEventListener('click', () => opts.onPause());

  el.querySelectorAll<HTMLInputElement>('input[data-k]').forEach((inp) => {
    const k = inp.dataset.k as keyof Settings;
    if (inp.type === 'checkbox') {
      inp.checked = s[k] as boolean;
      inp.addEventListener('change', () => { (s[k] as boolean) = inp.checked; commit(); });
    } else {
      inp.value = String(s[k]);
      inp.addEventListener('input', () => { (s[k] as number) = Number(inp.value); commit(); });
    }
  });

  return {
    setScore(n: number) { scoreEl.textContent = String(n); },
    destroy() { el.remove(); },
  };
}
