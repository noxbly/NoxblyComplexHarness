import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 결과를 index.html 한 파일로 (검증·미리보기를 html 모드와 같게)
export default defineConfig({ plugins: [vue(), viteSingleFile()], base: './', logLevel: 'warn', build: { reportCompressedSize: false } });
