import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Private object storage boundary. Production implementation talks to a
 * private Supabase Storage bucket with the server-only service_role client.
 * Downloads are only ever exposed as short-lived signed URLs minted here;
 * the bucket itself is never public.
 */
export interface StorageService {
  upload(input: {
    path: string;
    body: Buffer;
    contentType: string;
  }): Promise<void>;
  createSignedUrl(path: string, ttlSeconds: number): Promise<{ url: string; expiresAt: string }>;
  delete(paths: string[]): Promise<void>;
}

export class SupabaseStorageService implements StorageService {
  constructor(
    private readonly client: SupabaseClient,
    private readonly bucket: string,
  ) {}

  async upload(input: { path: string; body: Buffer; contentType: string }): Promise<void> {
    const { error } = await this.client.storage
      .from(this.bucket)
      .upload(input.path, input.body, {
        contentType: input.contentType,
        upsert: false,
      });
    if (error) {
      throw new Error(`Storage upload failed for "${input.path}": ${error.message}`);
    }
  }

  async createSignedUrl(
    path: string,
    ttlSeconds: number,
  ): Promise<{ url: string; expiresAt: string }> {
    const { data, error } = await this.client.storage
      .from(this.bucket)
      .createSignedUrl(path, ttlSeconds);
    if (error || !data) {
      throw new Error(`Failed to create signed URL for "${path}": ${error?.message ?? 'unknown error'}`);
    }
    return {
      url: data.signedUrl,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    };
  }

  async delete(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    const { error } = await this.client.storage.from(this.bucket).remove(paths);
    if (error) {
      throw new Error(`Storage delete failed: ${error.message}`);
    }
  }
}
