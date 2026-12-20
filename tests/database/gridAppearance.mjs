import { expect } from '@playwright/test';

export async function expectOpaqueGridSurfaces(locator) {
  const alphas = await locator.evaluateAll(nodes => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    return nodes.map(node => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = getComputedStyle(node).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3];
    });
  });
  expect(alphas.length).toBeGreaterThan(0);
  expect(alphas, '固定区域及行状态底层不得透出后方内容').toEqual(alphas.map(() => 255));
}
