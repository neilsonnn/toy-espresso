// Keep the 1080 × 1350 camera's entire gate. Integer multiples of 4 × 5
// prevent an extra raster resample when the window has an odd dimension.
export function frameSize(width, height, percent, mobile) {
  if (mobile) return { width, height }
  const step = Math.max(1, Math.floor((Math.min(width / 4, height / 5) * percent) / 100))
  return { width: 4 * step, height: 5 * step }
}

export const defaultScale = 90

export function initialScale(search) {
  const value = Number(search.get('viewport'))
  return value >= 25 && value <= 100 ? Math.round(value / 5) * 5 : defaultScale
}
