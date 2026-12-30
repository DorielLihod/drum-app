/** כל השירים נשמרים כ-PCM סטריאו של 16 ביט בקצב הזה, במקטעים. */
export const SAMPLE_RATE = 44100;
export const CHUNK = SAMPLE_RATE * 10;

export interface StereoChunk {
  l: Int16Array<ArrayBuffer>;
  r: Int16Array<ArrayBuffer>;
}

export const chunkCount = (length: number): number => Math.ceil(length / CHUNK);
export const chunkLength = (length: number, i: number): number => Math.min(CHUNK, length - i * CHUNK);
