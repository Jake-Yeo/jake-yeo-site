import { useEffect } from 'react';

/**
 * Tracks the pointer over any `.card` and exposes its position as
 * `--spot-x` / `--spot-y` so CSS can paint a soft spotlight that follows it.
 */
const useCardSpotlight = () => {
  useEffect(() => {
    if (typeof window.matchMedia !== 'function' || !window.matchMedia('(hover: hover)').matches) return;
    let frame = 0;
    let pending: { card: HTMLElement; x: number; y: number } | null = null;

    const flush = () => {
      frame = 0;
      if (!pending) return;
      pending.card.style.setProperty('--spot-x', `${pending.x}px`);
      pending.card.style.setProperty('--spot-y', `${pending.y}px`);
      pending = null;
    };

    const onPointerMove = (event: PointerEvent) => {
      const card = (event.target as Element | null)?.closest?.<HTMLElement>('.card');
      if (!card) return;
      const rect = card.getBoundingClientRect();
      pending = { card, x: event.clientX - rect.left, y: event.clientY - rect.top };
      if (!frame) frame = window.requestAnimationFrame(flush);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.cancelAnimationFrame(frame);
    };
  }, []);
};

export default useCardSpotlight;
