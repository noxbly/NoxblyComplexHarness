import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 결과를 index.html 한 파일로 (검증·미리보기를 html 모드와 같게)
export default defineConfig({ plugins: [react(), viteSingleFile()], base: './', logLevel: 'warn', build: { reportCompressedSize: false } });
