---
"@volvel/sdk": patch
---

### For operators

- **The documentation names the four rights that a key for Amazon S3 needs.** They are `s3:ListBucket` on the bucket, and `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on the files in it. The pages did not name `s3:ListBucket` before. Without it, the instance stops at start with "boot failed". "Use your own object store" now has a policy to copy.
