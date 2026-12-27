import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MotionLayer } from '@/lib/motion/motion-layer';
import { motionSelection } from '@/lib/motion/selection';
import { defaultStudio } from '@/lib/motion-studio';
import { paintSurface } from '@/lib/motion/texture';
import { paint } from '@/lib/motion/engine';

vi.mock('@/lib/motion/texture', () => ({ paintSurface: vi.fn(() => document.createElement('canvas')) }));
vi.mock('@/lib/motion/engine', () => ({ paint: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('scrubs and changes server phase without exposing the source or discarding its texture', async () => {
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    pending.set(++id, fn);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (n: number) => pending.delete(n));
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubGlobal('ResizeObserver', undefined);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(190);
  let hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  function tick(t: number) {
    const frames = [...pending.values()];
    pending.clear();
    act(() => {
      for (const frame of frames) frame(t);
    });
  }
  vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(8);
  const studio = defaultStudio();
  studio.remove.effects = ['eclipse'];
  const selection = motionSelection(studio, { kind: 'remove', origin: 'any', mobile: false, seed: 'a' });
  const draw = (key: string, progress: number, active = true) => (
    <section>
      <div data-testid="real" style={{ opacity: 0.87 }} />
      <MotionLayer
        kind="remove"
        selection={selection}
        frame={() => ({ progress, settled: false })}
        active={active}
        refreshKey={key}
        primary="#b1519cff"
        preview
      />
    </section>
  );
  const view = render(draw('0', 0.3));
  const real = view.getByTestId('real');
  await vi.waitFor(() => expect(pending.size).toBe(1));
  tick(10);
  expect(real.style.opacity).toBe('0');
  const overlay = view.container.querySelector('canvas')!;
  const width = overlay.width;
  for (let n = 1; n < 10; n++) {
    view.rerender(draw(String(n), 0.3 + 0.02 * n));
    expect(overlay.width).toBe(width);
    expect(real.style.opacity).toBe('0');
    tick(10 + n * 16);
  }
  expect(paintSurface).toHaveBeenCalledTimes(1);
  expect(paint).toHaveBeenCalledTimes(10);
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(pending.size).toBe(0);
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  tick(200);
  expect(paint).toHaveBeenCalledTimes(11);
  for (const hz of [60, 90, 120]) {
    const before = vi.mocked(paint).mock.calls.length;
    for (let n = 1; n <= 6; n++) tick(hz * 10 + (1000 * n) / hz);
    expect(vi.mocked(paint).mock.calls.length - before).toBe(6);
  }
  view.rerender(draw('stop', 0, false));
  expect(real.style.opacity).toBe('0.87');
  expect(pending.size).toBe(0);
  view.unmount();
});

it('finishes the native reveal when the renderer arrives late without replaying creation', async () => {
  const request = vi.fn<(draw: FrameRequestCallback) => number>().mockReturnValue(1);
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubGlobal('ResizeObserver', undefined);
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel, playState: 'running' }));
  const studio = defaultStudio();
  studio.create.effects = ['matrix'];
  const selection = motionSelection(studio, { kind: 'create', origin: 'any', mobile: false, seed: 'a' });
  // The initial commit can itself take several frames on a busy WebView.
  let progress = 0.14;
  const screen = render(
    <section>
      <div
        ref={(node) => {
          if (node) Object.defineProperty(node, 'animate', { value: animate, configurable: true });
        }}
      />
      <MotionLayer
        kind="create"
        selection={selection}
        frame={() => ({ progress, settled: false })}
        active
        refreshKey="pending"
        primary="#a753ec"
      />
    </section>,
  );
  expect(animate).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ fill: 'both' }));
  await vi.waitFor(() => expect(request).toHaveBeenCalled());
  progress = 0.75;
  act(() => request.mock.calls[0][0](950));
  expect(paint).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  screen.unmount();
  expect(cancel).toHaveBeenCalled();
});
