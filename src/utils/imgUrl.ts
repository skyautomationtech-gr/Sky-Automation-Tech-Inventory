import { ImageHostingProvider, ImageHostingSettings } from '../types';

export const DEFAULT_CLOUDINARY_CLOUD_NAME = 'cdysd6og';
export const DEFAULT_CLOUDINARY_UPLOAD_PRESET = 'sat_products';

export const DEFAULT_IMAGE_HOSTING_SETTINGS: ImageHostingSettings = {
  provider: 'cloudinary',
  cloudName: DEFAULT_CLOUDINARY_CLOUD_NAME,
  uploadPreset: DEFAULT_CLOUDINARY_UPLOAD_PRESET,
};

export type ImageDisplaySize = 'thumb' | 'card' | 'full';

const CLOUDINARY_TRANSFORM_BY_SIZE: Record<ImageDisplaySize, string> = {
  thumb: 'c_fill,w_200,h_200,q_auto,f_auto',
  card: 'c_fill,w_500,h_500,q_auto,f_auto',
  full: 'c_limit,w_1280,q_auto,f_auto',
};

const KNOWN_TRANSFORM_VALUES = new Set(Object.values(CLOUDINARY_TRANSFORM_BY_SIZE));

export function normalizeImageHostingSettings(
  input?: Partial<ImageHostingSettings> | null
): ImageHostingSettings {
  const rawProvider = String(input?.provider || '').trim().toLowerCase();
  const provider: ImageHostingProvider = rawProvider === 'firebase' ? 'firebase' : 'cloudinary';
  const cloudName =
    typeof input?.cloudName === 'string' && input.cloudName.trim()
      ? input.cloudName.trim()
      : DEFAULT_CLOUDINARY_CLOUD_NAME;
  const uploadPreset =
    typeof input?.uploadPreset === 'string' && input.uploadPreset.trim()
      ? input.uploadPreset.trim()
      : DEFAULT_CLOUDINARY_UPLOAD_PRESET;

  return {
    provider,
    cloudName,
    uploadPreset,
    ...(typeof input?.updatedAt === 'number' ? { updatedAt: input.updatedAt } : {}),
    ...(typeof input?.updatedBy === 'string' && input.updatedBy.trim()
      ? { updatedBy: input.updatedBy.trim() }
      : {}),
  };
}

let activeImageHostingSettings: ImageHostingSettings = {
  ...DEFAULT_IMAGE_HOSTING_SETTINGS,
};

export function setActiveImageHostingSettings(
  settings?: Partial<ImageHostingSettings> | null
): void {
  if (!settings) {
    activeImageHostingSettings = { ...DEFAULT_IMAGE_HOSTING_SETTINGS };
    return;
  }
  activeImageHostingSettings = normalizeImageHostingSettings(settings);
}

export function getActiveImageHostingSettings(): ImageHostingSettings {
  return { ...activeImageHostingSettings };
}

export function isCloudinaryUrl(url?: string | null): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  return /^https?:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//i.test(trimmed);
}

export function isImageKitUrl(url?: string | null): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname.toLowerCase() === 'ik.imagekit.io'
    );
  } catch {
    return false;
  }
}

/**
 * Formats ImageKit delivery URLs with `?tr=w-XXX` ONLY for ik.imagekit.io URLs.
 * All other URLs (Cloudinary, Firebase Storage, blob:, data:, relative paths) are returned untouched.
 */
export function getImageUrl(
  url?: string | null,
  options?: { width?: number }
): string {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (!isImageKitUrl(trimmed)) return trimmed;

  const rawWidth = options?.width;
  if (typeof rawWidth !== 'number' || !Number.isFinite(rawWidth) || rawWidth <= 0) {
    return trimmed;
  }
  const width = Math.max(1, Math.round(rawWidth));

  try {
    const parsed = new URL(trimmed);
    const existingTr = parsed.searchParams.get('tr');
    if (existingTr) {
      const cleanedParts = existingTr
        .split(',')
        .map((p) => p.trim())
        .filter((p) => p && !/^w-\d+$/i.test(p));
      cleanedParts.unshift(`w-${width}`);
      parsed.searchParams.set('tr', cleanedParts.join(','));
      return parsed.toString();
    }
    parsed.searchParams.set('tr', `w-${width}`);
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

const IMAGEKIT_WIDTH_BY_SIZE: Record<ImageDisplaySize, number | undefined> = {
  thumb: 200,
  card: 500,
  full: undefined,
};

/**
 * Formats ImageKit (`ik.imagekit.io`) and legacy Cloudinary (`res.cloudinary.com`) delivery URLs
 * with size-specific on-the-fly transforms.
 * Firebase Storage, blob:, data:, and relative paths are returned unchanged.
 */
export function imgUrl(url?: string | null, size: ImageDisplaySize = 'card'): string {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  if (isImageKitUrl(trimmed)) {
    const width = IMAGEKIT_WIDTH_BY_SIZE[size];
    return width ? getImageUrl(trimmed, { width }) : trimmed;
  }

  if (!isCloudinaryUrl(trimmed)) return trimmed;

  const transform = CLOUDINARY_TRANSFORM_BY_SIZE[size] || CLOUDINARY_TRANSFORM_BY_SIZE.card;
  const marker = '/image/upload/';
  const markerIdx = trimmed.toLowerCase().indexOf(marker);
  if (markerIdx === -1) return trimmed;

  const prefix = trimmed.slice(0, markerIdx + marker.length);
  const rest = trimmed.slice(markerIdx + marker.length);
  if (!rest) return trimmed;

  const parts = rest.split('/');
  const firstPart = parts[0] || '';
  const looksLikeManagedTransform =
    KNOWN_TRANSFORM_VALUES.has(firstPart) ||
    /(?:^|,)(?:c_fill|c_limit|w_\d+|h_\d+|q_auto|f_auto)(?:,|$)/.test(firstPart);

  if (looksLikeManagedTransform) {
    parts[0] = transform;
    return `${prefix}${parts.join('/')}`;
  }

  return `${prefix}${transform}/${rest}`;
}
