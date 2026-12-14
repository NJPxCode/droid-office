export function guessPlace(now = new Date()): { lat: number; lon: number } {
  const y = now.getFullYear();
  const jan = -new Date(y, 0, 1).getTimezoneOffset();
  const jul = -new Date(y, 6, 1).getTimezoneOffset();
  return { lat: jan > jul ? -34 : 40, lon: (Math.min(jan, jul) / 60) * 15 };
}
