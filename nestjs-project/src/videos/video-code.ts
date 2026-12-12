import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';

const ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

@Injectable()
export class VideoCode {
  next(): string | Promise<string> {
    return Array.from(
      { length: 12 },
      () => ALPHABET[randomInt(ALPHABET.length)],
    ).join('');
  }
}
