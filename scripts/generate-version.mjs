/**
 * Build Script: generate-version.mjs
 * Generates public/version.json with timestamp and build hash on every build.
 */
import fs from 'fs';
import path from 'path';

const versionData = {
  buildId: 'sat_build_' + Date.now(),
  builtAt: new Date().toISOString(),
};

const publicDir = path.resolve('public');
if (!fs.existsSync(publicDir)) {
  fs.mkdirSync(publicDir, { recursive: true });
}

fs.writeFileSync(
  path.join(publicDir, 'version.json'),
  JSON.stringify(versionData, null, 2),
  'utf8'
);

console.log('[generate-version] Generated public/version.json ->', versionData.buildId);
