import {
  compressSingleImage,
  deleteMediaObject,
  uploadDocumentAsset,
  uploadImage,
  validateDocumentUploadFile,
  validateImageUploadFile,
} from '../utils/mediaUpload';

export interface CompressedImageResult {
  blob: Blob;
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
}

export function validateImageFile(file: File): string | null {
  return validateImageUploadFile(file);
}

export async function compressImageFile(
  file: File,
  maxDimension: number = 1600,
  quality: number = 0.8
): Promise<CompressedImageResult> {
  return compressSingleImage(file, maxDimension, quality);
}

/**
 * Compresses an image client-side (<= 1600px, WebP/JPEG 0.8) and uploads to ImageKit.
 * Product photos route to `/pre-orders`; payment receipts route to `/receipts`.
 * Returns only the final HTTPS URL string.
 */
export async function uploadPreOrderImage(
  file: File,
  folder: 'products' | 'receipts',
  options?: {
    onProgress?: (pct: number) => void;
    onPhase?: (phase: 'preparing' | 'uploading') => void;
    onMeta?: (meta: { sizeBytes: number; originalSizeBytes: number; mimeType: string }) => void;
    signal?: AbortSignal;
  }
): Promise<string> {
  const targetFolder = folder === 'receipts' ? '/receipts' : '/pre-orders';
  return uploadImage(file, targetFolder, {
    maxDimension: 1600,
    quality: 0.8,
    onPhase: options?.onPhase,
    onProgress: options?.onProgress,
    onMeta: options?.onMeta,
    signal: options?.signal,
  });
}

export function validatePreOrderDocumentFile(file: File): string | null {
  return validateDocumentUploadFile(file);
}

export interface UploadedPreOrderDocument {
  url: string;
  storagePath: string;
  contentType: string;
  fileSize: number;
  fileName: string;
  fallbackUsed?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Validates (JPG/PNG/WebP/HEIC/PDF):
 * - Image attachments upload via ImageKit (`/receipts` for receipts/supplier slips, `/pre-orders` for shipment docs)
 * - PDF documents upload to Firebase Storage under preOrders/{preOrderId}/docs/...
 */
export async function uploadPreOrderDocument(
  preOrderId: string,
  file: File,
  options?: {
    folder?: '/receipts' | '/pre-orders';
    onProgress?: (pct: number) => void;
    onPhase?: (phase: 'preparing' | 'uploading') => void;
    signal?: AbortSignal;
  }
): Promise<UploadedPreOrderDocument> {
  const targetPath =
    options?.folder === '/receipts'
      ? `receipts/preOrders/${preOrderId}`
      : `preOrders/${preOrderId}/docs`;
  return uploadDocumentAsset(file, targetPath, options);
}

export { deleteMediaObject };
