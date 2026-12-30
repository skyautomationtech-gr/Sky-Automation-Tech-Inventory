/**
 * Build Script: generate-version.mjs
 * Generates public/version.json with timestamp, compact version string, and build hash on every build.
 */
import fs from 'fs';
import path from 'path';

const now = new Date();
const pad = (value) => String(value).padStart(2, '0');
const version = `${now.getUTCFullYear()}.${pad(now.getUTCMonth() + 1)}.${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;

const versionData = {
  buildId: 'sat_build_' + now.getTime(),
  version,
  builtAt: now.toISOString(),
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

console.log('[generate-version] Generated public/version.json ->', versionData.buildId, `(v${versionData.version})`);
