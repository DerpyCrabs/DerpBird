import { domBinding } from 'effectweb';

// Canvas gets its own compositor layer inside the scrollable tab list.
export const tabLoader = domBinding('tab-loader', (canvas: HTMLCanvasElement) => {
  const context = canvas.getContext('2d');
  if (!context) return;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const path = new Path2D('M21 12a9 9 0 1 1-6.219-8.56');
  let step = 0;
  let timer: number | undefined;

  const draw = () => {
    const size = Math.max(1, Math.round(16 * window.devicePixelRatio));
    if (canvas.width !== size || canvas.height !== size) {
      canvas.width = size;
      canvas.height = size;
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, size, size);
    context.scale(size / 24, size / 24);
    context.translate(12, 12);
    context.rotate(step * Math.PI / 6);
    context.translate(-12, -12);
    context.lineWidth = 2;
    context.lineCap = 'round';
    context.strokeStyle = getComputedStyle(canvas).color;
    context.stroke(path);
    step = (step + 1) % 12;
  };
  const update = () => {
    window.clearInterval(timer);
    if (document.hidden) return;
    step = 0;
    draw();
    if (!motion.matches) timer = window.setInterval(draw, 800 / 12);
  };
  motion.addEventListener('change', update);
  document.addEventListener('visibilitychange', update);
  update();
  return () => {
    window.clearInterval(timer);
    motion.removeEventListener('change', update);
    document.removeEventListener('visibilitychange', update);
  };
});
