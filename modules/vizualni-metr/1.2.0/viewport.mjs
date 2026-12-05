import { contain } from './geometry.mjs';

export const MAX_ZOOM = 8;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const initialView = () => ({ zoom: 1, x: 0, y: 0 });

export function imageBox(size, view) {
  const base = contain(size.width, size.height, size.imageWidth, size.imageHeight);
  const width = base.width * view.zoom;
  const height = base.height * view.zoom;
  const maxX = Math.max(0, (width - size.width) / 2);
  const maxY = Math.max(0, (height - size.height) / 2);
  return {
    x: (size.width - width) / 2 + clamp(view.x, -maxX, maxX),
    y: (size.height - height) / 2 + clamp(view.y, -maxY, maxY),
    width, height
  };
}

export function zoomAt(size, startBox, requestedZoom, from, to = from) {
  const zoom = clamp(requestedZoom, 1, MAX_ZOOM);
  const center = imageBox(size, { zoom, x: 0, y: 0 });
  const pointX = (from.x - startBox.x) / startBox.width;
  const pointY = (from.y - startBox.y) / startBox.height;
  const box = imageBox(size, {
    zoom,
    x: to.x - pointX * center.width - center.x,
    y: to.y - pointY * center.height - center.y
  });
  return { zoom, x: box.x - center.x, y: box.y - center.y };
}
