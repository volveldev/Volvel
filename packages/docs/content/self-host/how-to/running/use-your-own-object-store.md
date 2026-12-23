---
title: Use your own object store
description: "Point an instance at an S3-compatible store you run, with the rights it needs."
subjects: [install, database]
---

## Use your own object store

By the end the instance keeps bundles, uploaded files and large payloads in a bucket you run, and the bundled store is not started.

## Before you start

- A bucket. It needs no bucket policy, versioning or lifecycle rule for the instance. If the store answers that the bucket does not exist, the instance tries to create it. If your key has no right to create buckets, create the bucket first.
- A key that can check that the bucket is there, and can read, write and delete the files in it. For Amazon S3, the next section gives the rights.

## Give the key its rights on Amazon S3

Amazon S3 needs four rights, in two groups. `s3:ListBucket` is a right on the bucket. The other three are rights on the files in it, which Amazon calls objects.

:::steps
1. In Amazon's IAM console, open **Policies** and select **Create policy**. In the **Policy editor**, select **JSON**.
2. Paste this policy. Replace `my-volvel-bucket` with the name of your bucket, in both `Resource` lines:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "s3:ListBucket",
         "Resource": "arn:aws:s3:::my-volvel-bucket"
       },
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
         "Resource": "arn:aws:s3:::my-volvel-bucket/*"
       }
     ]
   }
   ```

   The first `Resource` is the bucket. The second one ends in `/*` and is the files in the bucket. A right in the wrong group has no effect.
3. Save the policy, and attach it to the IAM user whose access key the instance uses.
:::

The instance does not list the files in the bucket. It needs `s3:ListBucket` for two other reasons:

- **The check of the bucket.** The instance sends the request `HeadBucket` at start and in each readiness check. Amazon has no right with that name: it asks for `s3:ListBucket`. Without the right, the instance stops at start.
- **A file that does not exist.** With the right, Amazon answers 404. Without it, Amazon answers 403, the same answer as for a key that is refused. Then the instance cannot tell that the file is missing.

If the bucket encrypts its files with a key from AWS KMS (SSE-KMS), the user also needs `kms:GenerateDataKey` and `kms:Decrypt` on that KMS key.

## Set it up

:::steps
1. In `deploy/compose/.env`, take `objectstore` out of `COMPOSE_PROFILES`.
2. Add the store's details:

   ```bash
   S3_ENDPOINT=https://s3.example.com
   S3_BUCKET=volvel
   S3_ACCESS_KEY_ID=...
   S3_SECRET_ACCESS_KEY=...
   ```

   `S3_REGION` is `us-east-1` unless you set it. `S3_FORCE_PATH_STYLE` is `true` unless you set it: most stores other than Amazon's need the bucket in the path. For Amazon's S3, set `S3_ENDPOINT=` to nothing and `S3_FORCE_PATH_STYLE=false`.
3. Restart: `docker compose -f deploy/compose/compose.yaml up -d`.
:::

## The result

`GET /api/v1/readyz` shows `objectStore` `ok`. The control plane checks the bucket at start and in each readiness check. Volvel gives up on a store that is silent for 60 seconds, and tries up to three times. So a person waits about 3 minutes at most for the error. A large file on a slow line is not cut off. The readiness check waits 3 seconds.

## If it does not work

- **The instance stops at start and the log says "boot failed".** The store refused the check of the bucket. The error is the store's own, and can be only `UnknownError`. A 403 has three usual causes: the key is wrong, the bucket belongs to somebody else, or, on Amazon S3, the key does not have `s3:ListBucket` on the bucket. Look at the first `Resource` line of the policy: it is the bucket's name without `/*`.
- **A file is asked for and is missing.** The database names a file the store does not have. That is said when the file is asked for, and not before. It comes from a database and a store restored from different moments.

Related: [Back up an instance](back-up-an-instance), [Settings](../../reference/settings).
