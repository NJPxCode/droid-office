if (process.env.CI === 'true' || process.env.NODE_ENV === 'production') process.exit(0);
let husky;
try {
  husky = (await import('husky')).default;
} catch {
  process.exit(0);
}
const note = husky();
if (note) console.log(`husky: ${note}`);
