declare const __OFFICE_GHOSTTY_WASM_URL__: string;
const wasmPath = typeof __OFFICE_GHOSTTY_WASM_URL__ === 'string' ? __OFFICE_GHOSTTY_WASM_URL__ : '/terminal/ghostty-vt.wasm';
let wasmModule: Promise<WebAssembly.Module> | undefined;
export const compileWasm = () =>
  (wasmModule ??= fetch(wasmPath)
    .then((res) => {
      if (!res.ok) throw new Error(`Ghostty WASM request failed (${res.status})`);
      return typeof WebAssembly.compileStreaming === 'function' && res.headers.get('content-type')?.startsWith('application/wasm') ? WebAssembly.compileStreaming(res) : res.arrayBuffer().then((bytes) => WebAssembly.compile(bytes));
    })
    .catch((err: unknown) => {
      wasmModule = undefined;
      throw err;
    }));
