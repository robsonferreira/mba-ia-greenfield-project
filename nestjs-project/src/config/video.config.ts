import { registerAs } from '@nestjs/config';
import * as Joi from 'joi';

export const videoEnvironmentSchema = Joi.object({
  VIDEO_S3_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  VIDEO_S3_PUBLIC_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  VIDEO_S3_ACCESS_KEY: Joi.string().required(),
  VIDEO_S3_SECRET_KEY: Joi.string().required(),
  VIDEO_S3_BUCKET: Joi.string().required(),
  VIDEO_REDIS_HOST: Joi.string().hostname().required(),
  VIDEO_REDIS_PORT: Joi.number().port().default(6379),
  VIDEO_QUEUE_NAME: Joi.string()
    .pattern(/^[a-zA-Z0-9_-]+$/)
    .required(),
  VIDEO_WORK_DIR: Joi.string().required(),
  VIDEO_MAX_BYTES: Joi.number().integer().positive().default(10_000_000_000),
  VIDEO_PART_BYTES: Joi.number()
    .integer()
    .min(5 * 1024 * 1024)
    .max(Joi.ref('VIDEO_MAX_BYTES'))
    .default(16 * 1024 * 1024),
  VIDEO_SESSION_SECONDS: Joi.number().integer().positive().default(86_400),
  VIDEO_LINK_SECONDS: Joi.number()
    .integer()
    .positive()
    .max(604_800)
    .default(900),
}).options({ allowUnknown: true, stripUnknown: true, abortEarly: false });

export default registerAs('video', () => {
  const env = Joi.attempt(process.env, videoEnvironmentSchema) as {
    VIDEO_S3_ENDPOINT: string;
    VIDEO_S3_PUBLIC_ENDPOINT: string;
    VIDEO_S3_ACCESS_KEY: string;
    VIDEO_S3_SECRET_KEY: string;
    VIDEO_S3_BUCKET: string;
    VIDEO_REDIS_HOST: string;
    VIDEO_REDIS_PORT: number;
    VIDEO_QUEUE_NAME: string;
    VIDEO_WORK_DIR: string;
    VIDEO_MAX_BYTES: number;
    VIDEO_PART_BYTES: number;
    VIDEO_SESSION_SECONDS: number;
    VIDEO_LINK_SECONDS: number;
  };

  return {
    storage: {
      endpoint: env.VIDEO_S3_ENDPOINT,
      publicEndpoint: env.VIDEO_S3_PUBLIC_ENDPOINT,
      credentials: {
        accessKeyId: env.VIDEO_S3_ACCESS_KEY,
        secretAccessKey: env.VIDEO_S3_SECRET_KEY,
      },
      bucket: env.VIDEO_S3_BUCKET,
    },
    redis: { host: env.VIDEO_REDIS_HOST, port: env.VIDEO_REDIS_PORT },
    queueName: env.VIDEO_QUEUE_NAME,
    workDirectory: env.VIDEO_WORK_DIR,
    maxBytes: env.VIDEO_MAX_BYTES,
    partBytes: env.VIDEO_PART_BYTES,
    sessionSeconds: env.VIDEO_SESSION_SECONDS,
    linkSeconds: env.VIDEO_LINK_SECONDS,
  };
});
