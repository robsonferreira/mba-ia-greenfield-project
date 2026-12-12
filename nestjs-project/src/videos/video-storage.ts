import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListPartsCommand,
  ListMultipartUploadsCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import videoConfig from '../config/video.config';

@Injectable()
export class VideoStorage implements OnModuleDestroy {
  readonly client: S3Client;
  readonly bucket: string;
  private readonly signingClient: S3Client;

  constructor(
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {
    const { endpoint, publicEndpoint, credentials, bucket } = config.storage;
    const options = {
      region: 'us-east-1',
      forcePathStyle: true,
      credentials,
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
    };
    this.bucket = bucket;
    this.client = new S3Client({ ...options, endpoint });
    this.signingClient = new S3Client({ ...options, endpoint: publicEndpoint });
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return;
    } catch (error) {
      if (
        !(error instanceof S3ServiceException) ||
        error.$metadata.httpStatusCode !== 404
      ) {
        throw error;
      }
    }

    try {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    } catch (error) {
      if (
        !(error instanceof S3ServiceException) ||
        error.name !== 'BucketAlreadyOwnedByYou'
      ) {
        throw error;
      }
    }
  }

  async recoverOrCreateMultipart(
    key: string,
    contentType?: string,
    signal = AbortSignal.timeout(5_000),
  ): Promise<string> {
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;
    const existing: string[] = [];
    do {
      const page = await this.client.send(
        new ListMultipartUploadsCommand({
          Bucket: this.bucket,
          Prefix: key,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }),
        { abortSignal: signal },
      );
      for (const upload of page.Uploads ?? []) {
        if (upload.Key === key && upload.UploadId)
          existing.push(upload.UploadId);
      }
      if (!page.IsTruncated) break;
      if (
        !page.NextKeyMarker ||
        (page.NextKeyMarker === keyMarker &&
          page.NextUploadIdMarker === uploadIdMarker)
      ) {
        throw new Error('Invalid multipart pagination markers');
      }
      keyMarker = page.NextKeyMarker;
      uploadIdMarker = page.NextUploadIdMarker;
    } while (keyMarker);

    // The caller holds the session lock and has confirmed that no ID is pinned.
    const [retained, ...unassociated] = existing;
    if (retained) {
      for (const uploadId of unassociated) {
        await this.client.send(
          new AbortMultipartUploadCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
          }),
          { abortSignal: signal },
        );
      }
      return retained;
    }
    const result = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
      { abortSignal: signal },
    );
    if (!result.UploadId)
      throw new Error('Storage did not return an upload ID');
    return result.UploadId;
  }

  async signPart(
    key: string,
    uploadId: string,
    partNumber: number,
    options = { expiresIn: this.config.linkSeconds } as {
      expiresIn: number;
      signingDate?: Date;
    },
  ): Promise<string> {
    return await getSignedUrl(
      this.signingClient,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      options,
    );
  }

  async listParts(
    key: string,
    uploadId: string,
  ): Promise<{ number: number; sizeBytes: number; etag: string }[]> {
    const parts: { number: number; sizeBytes: number; etag: string }[] = [];
    const abortSignal = AbortSignal.timeout(5_000);
    let marker: string | undefined;
    for (;;) {
      const page = await this.client.send(
        new ListPartsCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumberMarker: marker,
        }),
        { abortSignal },
      );
      for (const { PartNumber, Size, ETag } of page.Parts ?? []) {
        if (PartNumber === undefined || Size === undefined || !ETag) {
          throw new Error('Storage returned incomplete part metadata');
        }
        parts.push({ number: PartNumber, sizeBytes: Size, etag: ETag });
      }
      if (!page.IsTruncated) return parts;
      if (
        !page.NextPartNumberMarker ||
        Number(page.NextPartNumberMarker) <= Number(marker ?? 0)
      ) {
        throw new Error('Storage returned an invalid part pagination marker');
      }
      marker = page.NextPartNumberMarker;
    }
  }

  async signRead(
    key: string,
    options?: {
      contentType: string;
      signingDate: Date;
      contentDisposition?: string;
    },
  ): Promise<string> {
    return await getSignedUrl(
      this.signingClient,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: options?.contentType,
        ResponseContentDisposition: options?.contentDisposition,
        ResponseCacheControl: options ? 'private, no-store' : undefined,
      }),
      { expiresIn: this.config.linkSeconds, signingDate: options?.signingDate },
    );
  }

  async completeMultipart(
    key: string,
    uploadId: string,
    parts: readonly { number: number; etag: string }[],
    signal = AbortSignal.timeout(30_000),
  ): Promise<void> {
    const result = await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.map(({ number, etag }) => ({
            PartNumber: number,
            ETag: etag,
          })),
        },
      }),
      { abortSignal: signal },
    );
    if (result.Key !== key)
      throw new Error('Storage returned an unexpected object key');
  }

  async objectSize(key: string): Promise<number | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(5_000) },
      );
      if (result.ContentLength === undefined)
        throw new Error('Missing object size');
      return result.ContentLength;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      )
        return null;
      throw error;
    }
  }

  onModuleDestroy(): void {
    this.client.destroy();
    this.signingClient.destroy();
  }
}
