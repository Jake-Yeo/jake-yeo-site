import { useEffect, useRef } from 'react';

/**
 * Full-viewport canvas of warm "sand" grains. Grains drift on a slow dune-like
 * wave, are pushed aside by the pointer and spring back, and scatter outward
 * from a ripple when the page is clicked. Purely decorative (aria-hidden).
 *
 * - Respects prefers-reduced-motion (draws one static frame).
 * - Pauses while the tab is hidden.
 * - Does nothing in environments without canvas/matchMedia (e.g. jsdom tests).
 */

type Grain = { hx: number; hy: number; x: number; y: number; vx: number; vy: number; seed: number };
type Ripple = { x: number; y: number; start: number };

const SPACING = 22;
const RADIUS = 150;
const PUSH = 2.4;
const SPRING = 0.045;
const DAMPING = 0.84;
const RIPPLE_SPEED = 0.55; // px per ms
const RIPPLE_LIFE = 1400; // ms
const ALPHA_BUCKETS = 10;

type SandFieldProps = { visible?: boolean; running?: boolean };

const SandField = ({ visible = true, running: runningProp = true }: SandFieldProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runningRef = useRef(runningProp);
  const controlRef = useRef<{ setRunning: (value: boolean) => void } | null>(null);

  useEffect(() => {
    runningRef.current = runningProp;
    controlRef.current?.setRunning(runningProp);
  }, [runningProp]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.matchMedia !== 'function') return;
    let context: CanvasRenderingContext2D | null = null;
    try {
      context = canvas.getContext('2d');
    } catch {
      context = null;
    }
    if (!context) return;
    const ctx = context;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let grains: Grain[] = [];
    let ripples: Ripple[] = [];
    let width = 0;
    let height = 0;
    let frame = 0;
    let running = false;
    const pointer = { x: -9999, y: -9999, tx: -9999, ty: -9999, active: false };

    const build = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const spacing = width < 700 ? SPACING + 6 : SPACING;
      grains = [];
      for (let y = spacing / 2; y < height + spacing; y += spacing) {
        for (let x = spacing / 2; x < width + spacing; x += spacing) {
          const hx = x + (Math.random() - 0.5) * spacing * 0.7;
          const hy = y + (Math.random() - 0.5) * spacing * 0.7;
          grains.push({ hx, hy, x: hx, y: hy, vx: 0, vy: 0, seed: Math.random() * Math.PI * 2 });
        }
      }
    };

    const buckets: number[][] = Array.from({ length: ALPHA_BUCKETS }, () => []);

    const draw = (time: number) => {
      ctx.clearRect(0, 0, width, height);

      // Ease the pointer so the field feels weighty rather than twitchy.
      pointer.x += (pointer.tx - pointer.x) * 0.18;
      pointer.y += (pointer.ty - pointer.y) * 0.18;

      if (pointer.active) {
        const glow = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, RADIUS * 2.4);
        glow.addColorStop(0, 'rgba(227, 179, 65, 0.10)');
        glow.addColorStop(0.45, 'rgba(201, 123, 74, 0.045)');
        glow.addColorStop(1, 'rgba(201, 123, 74, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(pointer.x - RADIUS * 2.4, pointer.y - RADIUS * 2.4, RADIUS * 4.8, RADIUS * 4.8);
      }

      ripples = ripples.filter((ripple) => time - ripple.start < RIPPLE_LIFE);
      buckets.forEach((bucket) => { bucket.length = 0; });

      const t = time * 0.00022;
      const radiusSq = RADIUS * RADIUS;

      for (let i = 0; i < grains.length; i += 1) {
        const g = grains[i];

        if (pointer.active) {
          const dx = g.x - pointer.x;
          const dy = g.y - pointer.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < radiusSq && distSq > 0.01) {
            const dist = Math.sqrt(distSq);
            const force = (1 - dist / RADIUS) ** 2 * PUSH;
            g.vx += (dx / dist) * force;
            g.vy += (dy / dist) * force;
          }
        }

        for (let r = 0; r < ripples.length; r += 1) {
          const ripple = ripples[r];
          const age = time - ripple.start;
          const ring = age * RIPPLE_SPEED;
          const dx = g.hx - ripple.x;
          const dy = g.hy - ripple.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const band = Math.abs(dist - ring);
          if (band < 26) {
            const strength = (1 - band / 26) * (1 - age / RIPPLE_LIFE) * 3.2;
            g.vx += (dx / dist) * strength;
            g.vy += (dy / dist) * strength;
          }
        }

        g.vx = (g.vx + (g.hx - g.x) * SPRING) * DAMPING;
        g.vy = (g.vy + (g.hy - g.y) * SPRING) * DAMPING;
        g.x += g.vx;
        g.y += g.vy;

        // Slow travelling dunes give the field life when the pointer is idle.
        const dune = Math.sin(g.hx * 0.0065 + t * 3 + Math.sin(g.hy * 0.004 + t)) * 0.5 + 0.5;
        const shimmer = Math.sin(t * 9 + g.seed) * 0.5 + 0.5;
        const displacement = Math.min(Math.hypot(g.x - g.hx, g.y - g.hy) / 18, 1);
        const alpha = 0.12 + dune * 0.24 + shimmer * 0.06 + displacement * 0.5;
        const bucket = Math.min(ALPHA_BUCKETS - 1, Math.floor(alpha * ALPHA_BUCKETS));
        buckets[bucket].push(g.x, g.y, displacement);
      }

      for (let b = 0; b < ALPHA_BUCKETS; b += 1) {
        const list = buckets[b];
        if (!list.length) continue;
        const alpha = (b + 0.5) / ALPHA_BUCKETS;
        // Brighter grains warm from muted sand towards amber.
        const warm = b / (ALPHA_BUCKETS - 1);
        const red = Math.round(196 + warm * 31);
        const green = Math.round(170 + warm * 9);
        const blue = Math.round(140 - warm * 75);
        ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        for (let i = 0; i < list.length; i += 3) {
          const size = 1.7 + list[i + 2] * 1.3;
          ctx.rect(list[i] - size / 2, list[i + 1] - size / 2, size, size);
        }
        ctx.fill();
      }
    };

    const loop = (time: number) => {
      draw(time);
      frame = window.requestAnimationFrame(loop);
    };

    let enabled = runningRef.current;
    const start = () => {
      if (running || !enabled || reducedMotion.matches || document.hidden) return;
      running = true;
      frame = window.requestAnimationFrame(loop);
    };

    const stop = () => {
      running = false;
      window.cancelAnimationFrame(frame);
    };

    const renderStatic = () => {
      stop();
      pointer.active = false;
      grains.forEach((g) => { g.x = g.hx; g.y = g.hy; g.vx = 0; g.vy = 0; });
      draw(0);
    };

    const moveTo = (clientX: number, clientY: number) => {
      if (!pointer.active) {
        pointer.x = clientX;
        pointer.y = clientY;
      }
      pointer.tx = clientX;
      pointer.ty = clientY;
      pointer.active = true;
    };
    const ripple = (clientX: number, clientY: number) => {
      ripples.push({ x: clientX, y: clientY, start: performance.now() });
      if (ripples.length > 4) ripples.shift();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') moveTo(event.clientX, event.clientY);
    };
    const onPointerLeave = () => { pointer.active = false; };
    const onPointerDown = (event: PointerEvent) => {
      // Touches start scrolls, so they only ripple on a tap (see onTouchEnd).
      if (event.pointerType !== 'touch') ripple(event.clientX, event.clientY);
    };
    // touchmove keeps firing while a finger scrolls the page, unlike pointer
    // events, so the grains follow the finger during a swipe.
    let touchStart = { x: 0, y: 0, time: 0 };
    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) return;
      pointer.active = false;
      touchStart = { x: touch.clientX, y: touch.clientY, time: performance.now() };
      moveTo(touch.clientX, touch.clientY);
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (touch) moveTo(touch.clientX, touch.clientY);
    };
    const onTouchEnd = (event: TouchEvent) => {
      pointer.active = false;
      const touch = event.changedTouches[0];
      if (!touch) return;
      const moved = Math.hypot(touch.clientX - touchStart.x, touch.clientY - touchStart.y);
      if (moved < 10 && performance.now() - touchStart.time < 350) ripple(touch.clientX, touch.clientY);
    };
    let resizeTimer = 0;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        // Mobile browsers resize the viewport height while scrolling; only
        // rebuild when the width changes or the canvas would be too short.
        if (window.innerWidth === width && window.innerHeight <= height) return;
        build();
        if (!running) draw(0);
      }, 120);
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    const onMotionChange = () => (reducedMotion.matches ? renderStatic() : start());

    controlRef.current = {
      setRunning: (value: boolean) => {
        enabled = value;
        if (value) start();
        else stop();
      },
    };

    build();
    if (reducedMotion.matches) renderStatic();
    else if (enabled) start();
    else draw(0);

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    document.documentElement.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('blur', onPointerLeave);
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    reducedMotion.addEventListener?.('change', onMotionChange);

    return () => {
      stop();
      controlRef.current = null;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.clearTimeout(resizeTimer);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('blur', onPointerLeave);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMotion.removeEventListener?.('change', onMotionChange);
    };
  }, []);

  return <canvas ref={canvasRef} className={`sand-field ${visible ? '' : 'is-hidden'}`} aria-hidden="true" />;
};

export default SandField;
