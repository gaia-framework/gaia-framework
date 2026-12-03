import typescript from '@rollup/plugin-typescript';
import { dts } from 'rollup-plugin-dts';

export default [
  {
    external: ['@gaia-framework/core-sdk', '@simplewebauthn/browser', 'livekit-client'],
    input: 'src/index.ts',
    output: [
      {
        file: 'dist/index.js',
        format: 'esm',
        sourcemap: true,
      },
      {
        exports: 'named',
        file: 'dist/index.cjs',
        format: 'cjs',
        sourcemap: true,
      },
    ],
    plugins: [
      typescript({
        declaration: false,
        sourceMap: true,
        tsconfig: './tsconfig.json',
      }),
    ],
  },
  {
    external: ['@gaia-framework/core-sdk', '@simplewebauthn/browser', 'livekit-client'],
    input: 'build/types/index.d.ts',
    output: [
      { file: 'dist/index.d.ts', format: 'es' },
      { file: 'dist/index.d.cts', format: 'es' },
    ],
    plugins: [dts()],
  },
];
