import { useEffect, useState } from 'react';

const GREEN = '158 64%'; // no photo: matches the letter circle
const NEUTRAL = '220 6%'; // black-and-white photos, or one whose colours can't be read

const known = new Map<string, Promise<string>>();

/** The main colour of a picture's pixels as "hue saturation%" (its brightness is left to the CSS). */
export function mainColour(pixels: Uint8ClampedArray): string {
  // 24 slices of the colour wheel; vivid pixels count more, near-grey and near-black ones don't.
  const slices = Array.from({ length: 24 }, () => ({ weight: 0, x: 0, y: 0, sat: 0 }));
  let seen = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    seen++;
    const [r, g, b] = [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255];
    const max = Math.max(r, g, b);
    const range = max - Math.min(r, g, b);
    if (max < 0.12 || range < 0.08) continue;
    const sixth = max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
    const angle = (sixth * Math.PI) / 3;
    const slice = slices[Math.floor(sixth * 4) % 24];
    slice.weight += range;
    slice.x += Math.cos(angle) * range;
    slice.y += Math.sin(angle) * range;
    slice.sat += (range / max) * range;
  }
  // A colour often straddles two slices, so each one is judged together with its neighbours.
  const around = (i: number) => [slices[(i + 23) % 24], slices[i], slices[(i + 1) % 24]];
  const total = (i: number) => around(i).reduce((sum, s) => sum + s.weight, 0);
  const best = slices.map((_, i) => i).reduce((a, b) => (total(b) > total(a) ? b : a), 0);
  const weight = total(best);
  if (!seen || weight / seen < 0.02) return NEUTRAL;
  const sum = (key: 'x' | 'y' | 'sat') => around(best).reduce((n, s) => n + s[key], 0);
  const hue = Math.round((Math.atan2(sum('y'), sum('x')) * 180) / Math.PI + 360) % 360;
  const sat = Math.round(Math.min(75, Math.max(40, (sum('sat') / weight) * 100)));
  return `${hue} ${sat}%`;
}

function read(url: string): Promise<string> {
  const cached = known.get(url);
  if (cached) return cached;
  const found = new Promise<string>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 48;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(NEUTRAL);
        ctx.drawImage(img, 0, 0, 48, 48);
        resolve(mainColour(ctx.getImageData(0, 0, 48, 48).data));
      } catch {
        resolve(NEUTRAL);
      }
    };
    img.onerror = () => {
      known.delete(url); // maybe just offline: try again next time
      resolve(NEUTRAL);
    };
    img.src = url;
  });
  known.set(url, found);
  return found;
}

/** The colour for the light behind a profile photo. Worked out in the browser, once per photo. */
export function usePhotoColour(url: string | null): string {
  const [colour, setColour] = useState(url ? NEUTRAL : GREEN);
  useEffect(() => {
    if (!url) return setColour(GREEN);
    let current = true;
    void read(url).then((c) => current && setColour(c));
    return () => {
      current = false;
    };
  }, [url]);
  return colour;
}
