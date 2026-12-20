# Learn With Alpha: private course video storage

This branch adds direct multipart MP4 uploads to a private Cloudflare R2 bucket and short-lived playback URLs. Both video operations are routed through the existing /api/create-order function to stay within the Vercel Hobby serverless-function limit. It does not deploy the website or create a Cloudflare account.

## Required Vercel environment variables

Add these to the Vercel project for Preview and Production (values are secrets):

- `R2_ACCOUNT_ID`: Cloudflare account ID.
- `R2_ACCESS_KEY_ID`: R2 S3 access key ID.
- `R2_SECRET_ACCESS_KEY`: R2 S3 secret access key.
- `R2_BUCKET_NAME`: private bucket name.

The existing `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_KEY` are also required. Never put R2 credentials or the Supabase secret key in browser code.

## Cloudflare R2 setup

1. Create a private R2 bucket in the same Cloudflare account.
2. Create an R2 API token with Object Read & Write permission scoped only to that bucket.
3. Add the four environment variables above to Vercel.
4. Configure bucket CORS. Replace the example origin with the exact website origin(s):

```json
[
  {
    "AllowedOrigins": [
      "https://learn-with-alpha.vercel.app"
    ],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

For Preview deployments, add the exact preview origin only if you intend to test uploads there. Do not use a wildcard origin for production.

## Upload and playback behavior

- Admin uploads MP4 files using multipart chunks (64 MiB each) directly from the browser to R2. If the browser or network interrupts the upload, selecting the same file again resumes using already completed R2 parts.
- The R2 bucket stays private. The database stores only an `r2://courses/{courseId}/{slot}/{uuid}.mp4` object reference.
- Student playback requests a short-lived signed URL from the server. The server verifies the Supabase user, published lesson, active course entitlement and expiry before issuing it.
- Signed playback URLs expire after 15 minutes. Refresh the lesson page if a URL expires during a long pause.
- Use MP4 encoded with H.264 video and AAC audio for broad browser support. R2 stores the source file and serves HTTP byte-range requests; it does not transcode or generate adaptive HLS renditions.

## Upload size and cost

The application caps an individual MP4 at 20 GiB. Cloudflare R2 storage and request charges depend on current account pricing and usage. A 10 GB upload is not guaranteed to be free forever; check the Cloudflare billing page before storing large libraries.

## Verification checklist

- Verify R2 bucket CORS allows the website origin and exposes `ETag`.
- Upload a small MP4 first, save its lesson, and test playback using a student account with an active entitlement.
- Confirm an unentitled account receives HTTP 403 from `/api/create-order?lessonId=...`.
- Confirm a non-owner cannot call `/api/create-order`.
- Confirm R2 bucket objects cannot be fetched from a public URL without a signed URL.
- Run the repository security tests and verify Vercel Preview before manually deploying Production.
