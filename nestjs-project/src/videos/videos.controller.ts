import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { VideoDraftDto } from './dto/video-draft.dto';
import { CompleteUploadService } from './complete-upload.service';
import {
  CompleteUploadDto,
  CompletedUploadDto,
} from './dto/complete-upload.dto';
import { StartUploadService } from './start-upload.service';
import {
  AuthorizeUploadPartsDto,
  UploadPartsDto,
} from './dto/authorize-upload-parts.dto';
import { UploadPartsService } from './upload-parts.service';

import {
  DraftVideoStatusDto,
  FailedVideoStatusDto,
  ProcessingVideoStatusDto,
  ReadyVideoStatusDto,
  type VideoStatusDto,
} from './dto/video-status.dto';
import { VideoStatusService } from './video-status.service';

import { PlaybackLinkDto } from './dto/playback-link.dto';
import { VideoAccessService } from './video-access.service';
import { DownloadLinkDto } from './dto/download-link.dto';

const statusModels = [
  DraftVideoStatusDto,
  ProcessingVideoStatusDto,
  ReadyVideoStatusDto,
  FailedVideoStatusDto,
];
const errorSchema = { $ref: getSchemaPath(ApiErrorEnvelope) };

@ApiTags('videos')
@ApiExtraModels(ApiErrorEnvelope, ...statusModels)
@Controller('videos')
export class VideosController {
  constructor(
    private readonly uploads: StartUploadService,
    private readonly parts: UploadPartsService,
    private readonly completion: CompleteUploadService,
    private readonly status: VideoStatusService,
    private readonly access: VideoAccessService,
  ) {}

  @Post()
  @HttpCode(201)
  @ApiBearerAuth('access-token')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Reuse the same key to resume an identical request',
  })
  @ApiOperation({
    summary: 'Reserve a video draft and upload session',
    description:
      'Creates the draft in the authenticated user’s channel before initializing multipart storage.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft and upload session created',
    type: VideoDraftDto,
  })
  @ApiResponse({
    status: 200,
    description: 'Existing draft and session returned',
    type: VideoDraftDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid payload or idempotency key',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid or missing access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Authenticated user has no channel',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Idempotency key already used for different data',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 413,
    description: 'Declared size exceeds upload limit',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description: 'Storage or public code temporarily unavailable',
    schema: errorSchema,
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Headers('idempotency-key') key: string | undefined,
    @Body() input: CreateVideoDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VideoDraftDto> {
    const { created, draft } = await this.uploads.start(user.sub, key, input);
    response.status(created ? 201 : 200);
    return draft;
  }

  @Get(':code')
  @ApiBearerAuth('access-token')
  @ApiParam({
    name: 'code',
    description: 'Código permanente do vídeo.',
    example: '1a2B3c4D5e6F',
  })
  @ApiOperation({
    summary: 'Consultar o estado do próprio vídeo',
    description:
      'Lê o estado persistido pelo código permanente, sem emitir URLs temporárias.',
  })
  @ApiResponse({
    status: 200,
    description: 'Rascunho, processamento, vídeo pronto ou falha registrada.',
    schema: {
      oneOf: statusModels.map((model) => ({ $ref: getSchemaPath(model) })),
      discriminator: {
        propertyName: 'state',
        mapping: {
          draft: getSchemaPath(DraftVideoStatusDto),
          processing: getSchemaPath(ProcessingVideoStatusDto),
          ready: getSchemaPath(ReadyVideoStatusDto),
          error: getSchemaPath(FailedVideoStatusDto),
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Token de acesso ausente ou inválido.',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND para código inexistente ou vídeo de outro dono.',
    schema: errorSchema,
  })
  async findStatus(
    @CurrentUser() user: JwtPayload,
    @Param('code') code: string,
  ): Promise<VideoStatusDto> {
    return await this.status.find(user.sub, code);
  }

  @Post(':code/playback-links')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth('access-token')
  @ApiParam({ name: 'code', description: 'Código permanente do vídeo.' })
  @ApiOperation({
    summary: 'Emitir ou renovar o acesso à reprodução',
    description:
      'Envie sem corpo. O dono recebe um link temporário para ler o objeto de reprodução com GET Range.',
  })
  @ApiResponse({
    status: 200,
    description: 'Link temporário de reprodução.',
    type: PlaybackLinkDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Token de acesso ausente ou inválido.',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND para código inexistente ou vídeo de outro dono.',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'VIDEO_NOT_READY se o vídeo ainda não estiver pronto.',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description:
      'STORAGE_UNAVAILABLE se o objeto de reprodução estiver indisponível.',
    schema: errorSchema,
  })
  async issuePlaybackLink(
    @CurrentUser() user: JwtPayload,
    @Param('code') code: string,
  ): Promise<PlaybackLinkDto> {
    return await this.access.issue(user.sub, code, 'playback');
  }

  @Post(':code/download-links')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth('access-token')
  @ApiParam({ name: 'code', description: 'Código permanente do vídeo.' })
  @ApiOperation({
    summary: 'Emitir ou renovar o acesso ao download',
    description:
      'Envie sem corpo. O dono recebe um link temporário para baixar o vídeo original do MinIO como anexo.',
  })
  @ApiResponse({
    status: 200,
    description: 'Link temporário para baixar o original.',
    type: DownloadLinkDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Token de acesso ausente ou inválido.',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND para código inexistente ou vídeo de outro dono.',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'VIDEO_NOT_READY se o vídeo ainda não estiver pronto.',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description: 'STORAGE_UNAVAILABLE se o original estiver indisponível.',
    schema: errorSchema,
  })
  async issueDownloadLink(
    @CurrentUser() user: JwtPayload,
    @Param('code') code: string,
  ): Promise<DownloadLinkDto> {
    return await this.access.issue(user.sub, code, 'download');
  }

  @Post(':code/uploads/:uploadId/parts')
  @HttpCode(200)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'List received parts and authorize uploads',
    description:
      'Returns the multipart inventory and signs direct uploads for requested parts that are missing or have the wrong size.',
  })
  @ApiResponse({
    status: 200,
    description: 'Received and pending parts',
    type: UploadPartsDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid part numbers',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid or missing access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video or matching upload session not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Upload is no longer open',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 410,
    description: 'Upload session expired',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description: 'Storage unavailable or upload not initialized',
    schema: errorSchema,
  })
  async authorizeParts(
    @CurrentUser() user: JwtPayload,
    @Param('code') code: string,
    @Param('uploadId') uploadId: string,
    @Body() input: AuthorizeUploadPartsDto,
  ): Promise<UploadPartsDto> {
    return await this.parts.authorize(
      user.sub,
      code,
      uploadId,
      input.partNumbers,
    );
  }

  @Post(':code/uploads/:uploadId/complete')
  @HttpCode(202)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete and accept a multipart upload',
    description:
      'Validates the ordered manifest in storage and records processing and the pending outbox event together.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload accepted',
    type: CompletedUploadDto,
  })
  @ApiResponse({
    status: 200,
    description: 'Previously accepted upload and current state',
    type: CompletedUploadDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid manifest format',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid or missing access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video or matching upload session not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Completion in progress or manifest mismatch',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 410,
    description: 'Upload session expired before completion',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 413,
    description: 'Uploaded bytes exceed the limit',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description: 'Storage is temporarily unavailable',
    schema: errorSchema,
  })
  async complete(
    @CurrentUser() user: JwtPayload,
    @Param('code') code: string,
    @Param('uploadId') uploadId: string,
    @Body() input: CompleteUploadDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CompletedUploadDto> {
    const { accepted, result } = await this.completion.complete(
      user.sub,
      code,
      uploadId,
      input.parts,
    );
    response.status(accepted ? 202 : 200);
    return result;
  }
}
