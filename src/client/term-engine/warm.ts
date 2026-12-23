import { compileWasm } from './wasm';
const warm = () => void Promise.all([import('./wterm-core'), import('./wterm-runtime'), compileWasm()]).catch(() => {});
if ('requestIdleCallback' in window) window.requestIdleCallback(warm, { timeout: 3000 });
else setTimeout(warm, 1000);
