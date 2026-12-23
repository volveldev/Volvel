# Fact-check: self-host/how-to/running/use-your-own-object-store.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `HeadBucket`, `GetObject`, `PutObject`, `DeleteObject`; `CreateBucket` only on 404; other answers stop boot. | `apps/control-plane/src/storage.ts:38-50` | writer, 2026-11-23 | holds |
| Timeouts connect 5 s, request 60 s. | `storage.ts:30` | writer, 2026-11-23 | holds |
| `S3_REGION` us-east-1, `S3_FORCE_PATH_STYLE` true by default. | generated settings (Files) | writer, 2026-11-23 | holds |
| For Amazon's S3 set `S3_ENDPOINT=` empty and path style false. | generated settings text: "Left out, Amazon's own for the region"; "false puts it in the hostname" | writer, 2026-11-23 | holds for the text; not run against Amazon |

## Second check (2026-11-23)

Run: an unknown bucket was created at start; a refused key stopped the instance with 'boot failed' and an error `UnknownError` (not naming the store): page corrected. A real external store and a key limited to four rights were not run.

## The rights on Amazon S3 (2026-12-23)

| Claim | Source | Checked by | Result |
| --- | --- | --- | --- |
| The requests are `HeadBucket`, `CreateBucket`, `GetObject`, `PutObject` and `DeleteObject`, with no version, ACL, tag or encryption header. | `apps/control-plane/src/storage.ts` | writer | holds |
| `HeadBucket` needs `s3:ListBucket`. | [HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html), Permissions | writer | holds |
| `GetObject` needs `s3:GetObject`. A missing object answers 404 with `s3:ListBucket`, and 403 without it. | [GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html), Permissions | writer | holds |
| `PutObject` needs `s3:PutObject`, and `DeleteObject` needs `s3:DeleteObject`. | [PutObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html), [DeleteObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObject.html), Permissions | writer | holds |
| `CreateBucket` with no ACL needs `s3:CreateBucket` only. | [CreateBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CreateBucket.html), Permissions | writer | holds |
| SSE-KMS also needs `kms:GenerateDataKey` and `kms:Decrypt`. | GetObject and PutObject, Permissions | writer | holds |
| The bucket's and the objects' `Resource` lines are apart. | [Example policies](https://docs.aws.amazon.com/AmazonS3/latest/userguide/example-policies-s3.html), the first example | writer | holds |
| The names in Amazon's IAM console. | [Create IAM policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_create-console.html) | writer | holds |

The policy was read against these pages. It was not tried on Amazon S3.
