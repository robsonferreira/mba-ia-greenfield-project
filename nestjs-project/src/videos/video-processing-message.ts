export const VIDEO_PROCESS_EVENT = 'video.process.v1';
export const VIDEO_QUEUE_TOKEN = 'video-processing';

export interface VideoProcessingMessage {
  eventId: string;
  videoId: string;
  version: number;
  type: typeof VIDEO_PROCESS_EVENT;
}
