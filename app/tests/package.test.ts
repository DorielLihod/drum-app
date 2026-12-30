import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { isZip, readPackage } from '../src/audio/package';

const info = {
  formatVersion: 1, name: 'בר צברי - פוקר', length: 441000, sampleRate: 44100, bpm: 95.6, confidence: 0.9,
  beats: [0.1, 0.72, 1.35], stems: { drums: 'drums.flac', rest: 'rest.flac' },
};
const audio = new Uint8Array([1, 2, 3]);
const zip = (files: Record<string, Uint8Array>) => new Blob([zipSync(files) as Uint8Array<ArrayBuffer>]);
const make = (change: object = {}, files: Record<string, Uint8Array> = { 'drums.flac': audio, 'rest.flac': audio }) =>
  zip({ 'song.json': strToU8(JSON.stringify({ ...info, ...change })), ...files });

describe('ייבוא ZIP', () => {
  it('ZIP תקין', async () => {
    const p = await readPackage(make());
    expect(p.info).toEqual({ name: info.name, length: info.length, bpm: 95.6, confidence: 0.9, beats: info.beats });
    expect(new Uint8Array(p.rest)).toEqual(audio);
  });
  it('ZIP שנארז מחדש עם תיקייה', async () => {
    const p = await readPackage(zip({ 'שיר/song.json': strToU8(JSON.stringify(info)), 'שיר/drums.flac': audio, 'שיר/rest.flac': audio }));
    expect(p.info.bpm).toBe(95.6);
  });
  it('חסר song.json, חסר ערוץ, או ZIP קטוע', async () => {
    await expect(readPackage(zip({ 'drums.flac': audio }))).rejects.toThrow(/song\.json/);
    await expect(readPackage(make({}, { 'rest.flac': audio }))).rejects.toThrow(/התופים/);
    await expect(readPackage(make({}, { 'drums.flac': audio }))).rejects.toThrow(/שאר השיר/);
    await expect(readPackage(make().slice(0, 100))).rejects.toThrow(/פגום/);
  });
  it('song.json לא תקין', async () => {
    await expect(readPackage(zip({ 'song.json': strToU8('{oops') }))).rejects.toThrow(/פגום/);
    await expect(readPackage(zip({ 'song.json': strToU8('null') }))).rejects.toThrow(/לא תקינים/);
    for (const bad of [{ bpm: 'x' }, { bpm: 0 }, { beats: [2, 1] }, { beats: null }, { length: -1 }, { name: '' }, { sampleRate: 48000 }, { stems: {} }]) {
      await expect(readPackage(make(bad)), JSON.stringify(bad)).rejects.toThrow(/לא תקינים/);
    }
    await expect(readPackage(make({ formatVersion: 2 }))).rejects.toThrow(/חדשה יותר/);
  });
  it('מזהה ZIP לפי התוכן ולא לפי השם', async () => {
    expect(await isZip(make())).toBe(true);
    expect(await isZip(new Blob(['ID3 mp3']))).toBe(false);
  });
});
