import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Config } from "./config.js";

/** The platform's file storage. Any S3-compatible store. */
export interface ObjectStore {
  /** Throws if the bucket cannot be reached. */
  check(): Promise<void>;
  /** Creates the bucket if it does not exist yet. */
  ensureBucket(): Promise<void>;
  put(key: string, body: string | Buffer, contentType: string): Promise<void>;
  /** Throws if there is no such object. */
  get(key: string): Promise<Buffer>;
  /** Undefined if there is no such object. Throws if the store cannot say. */
  find(key: string): Promise<Buffer | undefined>;
  /** Whether there is such an object, without reading it. Throws if the store cannot say. */
  has(key: string): Promise<boolean>;
  remove(key: string): Promise<void>;
  close(): void;
}

/**
 * How long nothing may be sent or received before a request is given up. It counts silence and not
 * the whole request, so a large file on a slow line is not cut off. The client tries three times
 * in all; a file that stops part way is not asked for again.
 *
 * A reader that pauses counts as silence too. So `get` takes the whole file before anybody gets
 * it: a person with a slow line never holds the store's connection.
 */
const SILENCE_MS = 60_000;

export class S3ObjectStore implements ObjectStore {
  readonly #client: S3Client;
  readonly #bucket: string;

  constructor(config: Config["s3"], silenceMs = SILENCE_MS) {
    this.#bucket = config.bucket;
    this.#client = new S3Client({
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      // A store that accepts and never answers must not hold a pass, a lock or a probe for ever.
      requestHandler: { connectionTimeout: 5_000, socketTimeout: silenceMs },
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    });
  }

  async check(): Promise<void> {
    await this.#client.send(new HeadBucketCommand({ Bucket: this.#bucket }));
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.check();
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      if (status !== 404) throw error;
      await this.#client.send(new CreateBucketCommand({ Bucket: this.#bucket }));
    }
  }

  async put(key: string, body: string | Buffer, contentType: string): Promise<void> {
    await this.#client.send(
      new PutObjectCommand({
        Bucket: this.#bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const result = await this.#client.send(
      new GetObjectCommand({ Bucket: this.#bucket, Key: key }),
    );
    if (!result.Body) throw new Error(`The stored object ${key} is empty.`);
    return Buffer.from(await result.Body.transformToByteArray());
  }

  async find(key: string): Promise<Buffer | undefined> {
    try {
      return await this.get(key);
    } catch (error) {
      if ((error as Error).name === "NoSuchKey") return undefined;
      throw error;
    }
  }

  async has(key: string): Promise<boolean> {
    try {
      await this.#client.send(new HeadObjectCommand({ Bucket: this.#bucket, Key: key }));
      return true;
    } catch (error) {
      if ((error as Error).name === "NotFound") return false;
      throw error;
    }
  }

  async remove(key: string): Promise<void> {
    await this.#client.send(new DeleteObjectCommand({ Bucket: this.#bucket, Key: key }));
  }

  close(): void {
    this.#client.destroy();
  }
}

/** An object store that lives in memory. For tests and for running scripts locally. */
export class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, Buffer>();
  async check() {}
  async ensureBucket() {}
  async put(key: string, body: string | Buffer) {
    this.objects.set(key, Buffer.from(body));
  }
  async get(key: string) {
    const found = this.objects.get(key);
    if (!found) throw new Error(`No stored object at ${key}.`);
    return found;
  }
  async find(key: string) {
    return this.objects.has(key) ? this.get(key) : undefined;
  }
  async has(key: string) {
    return this.objects.has(key);
  }
  async remove(key: string) {
    this.objects.delete(key);
  }
  close() {}
}
