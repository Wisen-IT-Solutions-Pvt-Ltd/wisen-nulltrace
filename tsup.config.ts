import { defineConfig } from 'tsup';

// Shortens members that only the library itself uses. Never add a name from src/types.ts.
const INTERNAL =
  /^(nextTraceId|inCallback|lastTrace|register|sequence|sources|nullishReceiver|settle|wrapValue|evicted|guard|counts|store|kill|trim|live|queue|alive|note|fail|reset|summary|disposed|items|head)$/;

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    proxy: 'src/proxy.ts',
    node: 'src/node.ts',
    console: 'src/console.ts',
    tools: 'src/tools.ts',
  },
  format: ['esm', 'cjs'],
  target: 'es2020',
  platform: 'neutral',
  external: [/^node:/],
  dts: true,
  splitting: true, // Also for CommonJS, so that all entry points share one copy.
  treeshake: true,
  minifySyntax: true,
  clean: true,
  esbuildOptions(options) {
    options.mangleProps = INTERNAL;
  },
});
