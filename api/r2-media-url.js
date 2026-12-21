'use strict';

const { ApiError } = require('../server/r2/storage.cjs');
const { validatedMediaTarget, createMigrationMediaUrl } = require('../server/r2/migration.cjs');

const ALLOWED_BUCKETS = new Set(['storenest-product-media', 'storenest-brand-media']);

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const branchPreview = process.env.VERCEL_ENV === 'preview'
    && process.env.VERCEL_GIT_COMMIT_REF === 'feat/r2-storage-integration';
  const enabledProduction = process.env.VERCEL_ENV === 'production'
    && process.env.R2_MEDIA_DELIVERY_ENABLED === 'true';
  if (!branchPreview && process.env.VERCEL_ENV !== 'production') {
    return res.status(404).json({ error: 'Not found.' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  try {
    const requestUrl = new URL(req.url || '/', 'https://storenest.invalid');
    const buckets = requestUrl.searchParams.getAll('bucket');
    const keys = requestUrl.searchParams.getAll('key');
    const parameterNames = [...requestUrl.searchParams.keys()];
    const automatic = requestUrl.searchParams.get('auto') === '1';
    if (parameterNames.length !== (automatic ? 3 : 2) || buckets.length !== 1 || keys.length !== 1
      || !ALLOWED_BUCKETS.has(buckets[0])) {
      throw new ApiError(400, 'Invalid migrated media reference.');
    }

    if (!enabledProduction && !branchPreview && !automatic) {
      return res.status(404).json({ error: 'Not found.' });
    }
    const [bucket] = buckets, [key] = keys;
    validatedMediaTarget(bucket, key);
    // Check availability without proxying media bytes. CSS, videos and social
    // crawlers cannot rely on an HTML image error handler for fallback.
    let location;
    const useR2 = branchPreview || (enabledProduction &&
      (!automatic || process.env.R2_MEDIA_DELIVERY_DEFAULT === 'true'));
    if (useR2) {
      try {
        const head = createMigrationMediaUrl(process.env, bucket, key, new Date(), true);
        const response = await fetch(head, {
          method: 'HEAD', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(2500)
        });
        if (response.status === 200 && response.headers.get('content-length') !== '0') {
          location = req.method === 'HEAD' ? head : createMigrationMediaUrl(process.env, bucket, key);
        }
      } catch {
        // Keep outages temporary and never include signing details in an error.
      }
    }
    if (location) res.setHeader('Cache-Control', 'private, max-age=60');
    else location = 'https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/' + bucket + '/' + key;
    res.setHeader('Location', location);
    return res.status(307).end();
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 502;
    const message = error instanceof ApiError ? error.message : 'Media URL could not be generated.';
    return res.status(status).json({ error: message });
  }
};
