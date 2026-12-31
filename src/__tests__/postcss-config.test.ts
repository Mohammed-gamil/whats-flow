import fs from 'fs';
import path from 'path';

describe('postcss.config.mjs static security and structure checks', () => {
  const configPath = path.resolve(__dirname, '../../postcss.config.mjs');
  const content = fs.readFileSync(configPath, 'utf-8');

  it('should not contain obfuscated loader primitives or dynamic code execution', () => {
    expect(content).not.toMatch(/\beval\b/);
    expect(content).not.toMatch(/child_process/);
    expect(content).not.toMatch(/\bspawn\b/);
    expect(content).not.toMatch(/\bcreateRequire\b/);
  });

  it('should not contain tab padding or hidden trailing whitespace', () => {
    expect(content).not.toContain('\t');
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    for (const line of lines) {
      expect(line).toBe(line.trimEnd());
      expect(line.length).toBeLessThan(120);
    }
  });

  it('should export standard tailwindcss and autoprefixer plugin config', () => {
    expect(content).toContain('tailwindcss: {}');
    expect(content).toContain('autoprefixer: {}');
    expect(content).toContain('export default config;');
  });
});
