// Шаг 0: каркас. Пока рисуем заглушку, на шаге 2 здесь появится Хэппи из спрайт-листов.

const canvas = document.querySelector<HTMLCanvasElement>('#cat');
if (!canvas) {
  throw new Error('Нет элемента #cat');
}
const ctx = canvas.getContext('2d');
if (!ctx) {
  throw new Error('Canvas 2D недоступен');
}

function draw(c: HTMLCanvasElement, g: CanvasRenderingContext2D): void {
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(c.clientWidth * dpr);
  c.height = Math.round(c.clientHeight * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, c.clientWidth, c.clientHeight);

  g.fillStyle = 'rgba(40, 40, 40, 0.85)';
  g.beginPath();
  g.roundRect(8, c.clientHeight / 2 - 24, c.clientWidth - 16, 48, 12);
  g.fill();

  g.fillStyle = '#fff';
  g.font = '15px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('Хэппи скоро будет здесь', c.clientWidth / 2, c.clientHeight / 2);
}

draw(canvas, ctx);
window.addEventListener('resize', () => draw(canvas, ctx));
