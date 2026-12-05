import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { QR_LOGO_SVG_MAX_BYTES } from '../utils/branding-qr-style.util';
import { verifyImageContent } from './icon-upload.service';

export interface BrandingAssetUploadedInterface {
  /** Public URL relative to the admin host (`/uploads/branding/<file>`). */
  readonly url: string;
  /** Original file name as supplied by the client (best-effort sanitised). */
  readonly originalName: string;
  /** MIME type verified from the file content (never the client's claim). */
  readonly mimeType: string;
  /** Stored size in bytes (after SVG validation, if applied). */
  readonly size: number;
}

/**
 * What an upload is for, when that changes what it may be.
 *
 *   - `asset` — the header logo, the PWA icon, card artwork: the slots' own
 *     ceilings, 2 MB for a raster file and `SVG_MAX_BYTES` (512 KB) for SVG.
 *   - `qr-logo` — a logo for the middle of the subscriber's QR codes. The
 *     cabinet inlines an SVG logo whole into every code and loads NO logo from
 *     an SVG over `QR_LOGO_SVG_MAX_BYTES` (96 KB) — silently, the code simply
 *     appears without it — so that is this purpose's SVG ceiling, refused here
 *     where the operator is told. Rasters keep the 2 MB: the cabinet redraws
 *     them to 256 px before they go anywhere.
 *
 * Every other rule — the types, the sniffing, the SVG reject-list — is the
 * same for both, through the same `verifyImageContent`.
 */
export type BrandingAssetPurpose = 'asset' | 'qr-logo';

interface PersistInput {
  readonly buffer: Buffer;
  readonly originalName: string;
  readonly mimeType: string;
  /** `asset` when absent. */
  readonly purpose?: BrandingAssetPurpose;
}

// Branding assets (header logo / square PWA icon) are small; 2 MB is generous.
// PNG/WEBP for the install icon, SVG allowed for the header logo (validated).
const MAX_FILE_SIZE = 2 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/png', 'image/webp', 'image/svg+xml']);

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
};

const AUTH_BACKGROUND_IMAGE_MAX_FILE_SIZE = 8 * 1024 * 1024;
// 100 MB, not 64: a thirty-second 1080p clip exported from a phone or an editor
// lands at 70–100 MB, and the old 64 MB ceiling refused a perfectly ordinary
// loop in the middle of an upload the operator had already waited for. The edge
// proxy widens this one route to 110m for the same reason (see
// `deploy/proxies/nginx/nginx.conf`, «Per-path body limits»), and the request
// timeout middleware gives this path 300s so a slow link can finish.
const AUTH_BACKGROUND_VIDEO_MAX_FILE_SIZE = 100 * 1024 * 1024;
const AUTH_BACKGROUND_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp']);
const AUTH_BACKGROUND_IMAGE_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
const MP4_BRANDS: ReadonlySet<string> = new Set([
  'isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VP', 'dash', 'mmp4', 'MSNV',
]);

export const BRANDING_AUTH_BACKGROUND_MAX_FILE_SIZE = AUTH_BACKGROUND_VIDEO_MAX_FILE_SIZE;

export interface BrandingAuthBackgroundUploadedInterface extends BrandingAssetUploadedInterface {
  readonly kind: 'image' | 'video';
}

function sniffBackgroundVideo(buffer: Buffer): { readonly mime: string; readonly ext: string } | null {
  if (buffer.length >= 12 && buffer.toString('latin1', 4, 8) === 'ftyp') {
    return MP4_BRANDS.has(buffer.toString('latin1', 8, 12)) ? { mime: 'video/mp4', ext: '.mp4' } : null;
  }
  if (buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return { mime: 'video/webm', ext: '.webm' };
  }
  return null;
}

/**
 * BrandingAssetUploadService
 * ──────────────────────────
 * Persists operator-uploaded branding assets (the header logo and the square
 * PWA install icon) on the admin host's local filesystem and returns a public
 * URL stored in `Settings.brandingSettings` (`logoUrl` / `pwaIconUrl`).
 *
 * Storage layout: `<dataRoot>/uploads/branding/<random>.<ext>` where
 * `<dataRoot>` defaults to `./data/uploads/branding` and is overridable via
 * `BRANDING_UPLOADS_DIR` (mounted as a docker volume in production). Served by
 * `main.ts`'s static handler under `/uploads`, and proxied + disk-cached by the
 * reiwa edge so the icon survives an admin outage.
 *
 * Security mirrors `IconUploadService` exactly — same `verifyImageContent`
 * gate, same reject-list for SVG, same rule that the stored extension comes
 * from the sniffed type and not from the client's declared one. `/uploads` is
 * unauthenticated and outside every Nest guard, so an SVG that survives this
 * check would execute in the admin origin when opened as a document. A
 * legitimate vector logo (paths, shapes, gradients, `fill="url(#id)"`) passes
 * untouched; one carrying script, an external reference, or an entity-encoded
 * URL is refused rather than partially cleaned.
 */
@Injectable()
export class BrandingAssetUploadService implements OnModuleInit {
  private readonly logger = new Logger(BrandingAssetUploadService.name);
  private uploadsDir!: string;

  public async onModuleInit(): Promise<void> {
    this.uploadsDir = this.resolveUploadsDir();
    await fs.mkdir(this.uploadsDir, { recursive: true });
    this.logger.log(`Branding asset uploads stored in ${this.uploadsDir}`);
  }

  public async persist(input: PersistInput): Promise<BrandingAssetUploadedInterface> {
    if (!ALLOWED_TYPES.has(input.mimeType)) {
      throw new BadRequestException(
        `Unsupported file type: ${input.mimeType}. Allowed: png, webp, svg.`,
      );
    }
    if (input.buffer.length === 0) {
      throw new BadRequestException('Uploaded file is empty');
    }
    if (input.buffer.length > MAX_FILE_SIZE) {
      throw new BadRequestException(
        `File exceeds ${Math.round(MAX_FILE_SIZE / 1024 / 1024)} MB limit`,
      );
    }

    const verified = verifyImageContent(input.buffer, input.mimeType, ALLOWED_TYPES, {
      svgMaxBytes: input.purpose === 'qr-logo' ? QR_LOGO_SVG_MAX_BYTES : undefined,
    });
    const ext = EXT_BY_MIME[verified.mimeType];
    const fileName = `${randomBytes(16).toString('hex')}${ext}`;
    const fullPath = join(this.uploadsDir, fileName);
    await fs.writeFile(fullPath, verified.buffer, { mode: 0o644 });
    return {
      url: `/uploads/branding/${fileName}`,
      originalName: sanitiseName(input.originalName),
      mimeType: verified.mimeType,
      size: verified.buffer.length,
    };
  }

  public async persistAuthBackground(input: PersistInput): Promise<BrandingAuthBackgroundUploadedInterface> {
    if (input.buffer.length === 0) {
      throw new BadRequestException('Uploaded file is empty');
    }
    const video = sniffBackgroundVideo(input.buffer);
    if (video !== null) {
      if (input.buffer.length > AUTH_BACKGROUND_VIDEO_MAX_FILE_SIZE) {
        throw new BadRequestException(
          `Video exceeds ${Math.round(AUTH_BACKGROUND_VIDEO_MAX_FILE_SIZE / 1024 / 1024)} MB limit`,
        );
      }
      return {
        url: await this.writeUpload(video.ext, input.buffer),
        kind: 'video',
        originalName: sanitiseName(input.originalName),
        mimeType: video.mime,
        size: input.buffer.length,
      };
    }
    if (!AUTH_BACKGROUND_IMAGE_TYPES.has(input.mimeType)) {
      throw new BadRequestException(
        `Unsupported file type: ${input.mimeType}. Allowed: png, jpg, webp, mp4, webm.`,
      );
    }
    if (input.buffer.length > AUTH_BACKGROUND_IMAGE_MAX_FILE_SIZE) {
      throw new BadRequestException(
        `Image exceeds ${Math.round(AUTH_BACKGROUND_IMAGE_MAX_FILE_SIZE / 1024 / 1024)} MB limit`,
      );
    }
    const verified = verifyImageContent(input.buffer, input.mimeType, AUTH_BACKGROUND_IMAGE_TYPES);
    return {
      url: await this.writeUpload(AUTH_BACKGROUND_IMAGE_EXT[verified.mimeType] ?? '.jpg', verified.buffer),
      kind: 'image',
      originalName: sanitiseName(input.originalName),
      mimeType: verified.mimeType,
      size: verified.buffer.length,
    };
  }

  private async writeUpload(ext: string, buffer: Buffer): Promise<string> {
    const fileName = `${randomBytes(16).toString('hex')}${ext}`;
    await fs.writeFile(join(this.uploadsDir, fileName), buffer, { mode: 0o644 });
    return `/uploads/branding/${fileName}`;
  }

  /**
   * Removes a previously stored branding asset. Best-effort: a missing file
   * resolves silently. Guards against path traversal by accepting only the
   * bare filename.
   */
  public async remove(url: string): Promise<void> {
    const match = /\/uploads\/branding\/([A-Za-z0-9._-]+)$/.exec(url);
    if (!match) return;
    const fileName = match[1];
    if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
      return;
    }
    await fs.rm(join(this.uploadsDir, fileName), { force: true }).catch((): void => undefined);
  }

  private resolveUploadsDir(): string {
    const fromEnv = process.env.BRANDING_UPLOADS_DIR;
    if (fromEnv && fromEnv.trim().length > 0) {
      return resolve(fromEnv);
    }
    return resolve(process.cwd(), 'data', 'uploads', 'branding');
  }
}

export const BRANDING_ASSET_MAX_FILE_SIZE = MAX_FILE_SIZE;

function sanitiseName(name: string): string {
  return name.replace(/[\r\n\t]/g, ' ').trim().slice(0, 200);
}
