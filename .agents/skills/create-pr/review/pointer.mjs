// This drawing lives only in the recorded Playwright page. It never receives input.
function mountPointer() {
  if (!document.documentElement) {
    addEventListener('DOMContentLoaded', mountPointer, {once:true});
    return;
  }
  if (window !== window.top || document.querySelector('[data-review-pointer]')) return;
  const layer = document.createElement('div');
  layer.dataset.reviewPointer = '';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  layer.style.cssText = 'position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important';
  const root = layer.attachShadow({mode:'open'});
  root.innerHTML = `
    <style>
      * { pointer-events: none; position: absolute; top: 0; left: 0 }
      svg { filter: drop-shadow(0 1px 1px #0007); margin: -2px 0 0 -2px }
      i { margin: -18px; width: 30px; height: 30px; border: 3px solid #ffab26;
          background: #ffbf4240; border-radius: 50%; box-shadow: 0 0 0 1px #51280080 }
    </style>
    <svg width="16" height="22" viewBox="0 0 16 22">
      <path d="M2 2 L13.5 13 H8.2 L11 19 L8 20.3 L5.3 14.3 L2 17.6 Z"
        fill="#141820" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>
    </svg>`;
  document.documentElement.append(layer);
  const arrow = root.querySelector('svg');
  arrow.style.visibility = 'hidden';
  function move({clientX,clientY}) {
    arrow.style.visibility = 'visible';
    arrow.style.transform = 'translate(' + clientX + 'px,' + clientY + 'px)';
  }
  addEventListener('pointermove', move, true);
  addEventListener('pointerdown', event => {
    move(event);
    const ring = document.createElement('i');
    ring.style.left = event.clientX + 'px';
    ring.style.top = event.clientY + 'px';
    root.prepend(ring);
    const ripple = ring.animate([
      {transform:'scale(.35)',opacity:1},
      {transform:'scale(1.2)',opacity:1,offset:.38},
      {transform:'scale(1.8)',opacity:0}
    ], {duration:540, easing:'ease-out'});
    ripple.onfinish = () => ring.remove();
  }, true);
}

export async function walkthrough(page) {
  await page.evaluate(mountPointer);
  await page.addInitScript(mountPointer);
  const {width, height} = page.viewportSize();
  let x = width * .62, y = height * .82;
  await page.mouse.move(x,y);

  async function moveTo(locator) {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw Error('The walkthrough target is hidden');
    const dx = box.x + box.width / 2 - x, dy = box.y + box.height / 2 - y;
    const ms = Math.min(760, 280 + Math.hypot(dx,dy) * .75);
    const start = performance.now();
    for (;;) {
      const t = Math.min(1, (performance.now() - start) / ms);
      const eased = t * t * (3 - 2 * t);
      await page.mouse.move(x + dx * eased, y + dy * eased);
      if (t === 1) break;
      await page.waitForTimeout(16);
    }
    x += dx;
    y += dy;
    await page.waitForTimeout(140);
  }
  return {
    moveTo,
    async click(locator) {
      await moveTo(locator);
      await locator.click();
      await page.waitForTimeout(450);
    },
  };
}
