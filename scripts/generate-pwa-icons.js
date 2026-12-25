import sharp from 'sharp';
import fs from 'fs';
import path from 'path';

async function generateIcons() {
  const publicDir = path.resolve('public');
  const sourceLogoPath = path.join(
    publicDir,
    'assets',
    'aistudio',
    'f7655215-ebc5-41e0-bb3e-58d6744158a3_02df8a9e.png'
  );
  const logoBuffer = fs.readFileSync(sourceLogoPath);

  console.log('Generating PWA icons from new logo...');

  // 1. 192x192 PNG
  await sharp(logoBuffer)
    .resize(192, 192, { fit: 'contain', background: { r: 15, g: 23, b: 42, alpha: 0 } })
    .png()
    .toFile(path.join(publicDir, 'pwa-192x192.png'));
  console.log('✓ Created pwa-192x192.png');

  // 2. 512x512 PNG
  await sharp(logoBuffer)
    .resize(512, 512, { fit: 'contain', background: { r: 15, g: 23, b: 42, alpha: 0 } })
    .png()
    .toFile(path.join(publicDir, 'pwa-512x512.png'));
  console.log('✓ Created pwa-512x512.png');

  // 3. apple-touch-icon.png (180x180)
  await sharp(logoBuffer)
    .resize(180, 180, { fit: 'contain', background: { r: 15, g: 23, b: 42, alpha: 1 } })
    .png()
    .toFile(path.join(publicDir, 'apple-touch-icon.png'));
  console.log('✓ Created apple-touch-icon.png');

  // 4. Maskable 512x512 PNG: Safe zone margin on all sides
  const innerIconBuffer = await sharp(logoBuffer)
    .resize(410, 410, { fit: 'contain', background: { r: 15, g: 23, b: 42, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: { r: 15, g: 23, b: 42, alpha: 1 } // #0f172a
    }
  })
    .composite([{
      input: innerIconBuffer,
      top: 51,
      left: 51
    }])
    .png()
    .toFile(path.join(publicDir, 'pwa-maskable-512x512.png'));
  console.log('✓ Created pwa-maskable-512x512.png with safe-zone margin');

  // 5. favicon.ico / favicon.png (64x64)
  await sharp(logoBuffer)
    .resize(64, 64, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toFile(path.join(publicDir, 'favicon.ico'));
  console.log('✓ Created favicon.ico');

  console.log('All PWA icons generated successfully!');
}

generateIcons().catch(err => {
  console.error('Error generating icons:', err);
  process.exit(1);
});
