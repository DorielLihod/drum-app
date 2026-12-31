import { expect, it } from 'vitest';
import { videoId } from '../src/youtube';

it.each([
  'https://youtu.be/dQw4w9WgXcQ?si=abc',
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s',
  'https://m.youtube.com/watch?list=x&v=dQw4w9WgXcQ',
  'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
  'https://youtube.com/shorts/dQw4w9WgXcQ',
  'https://www.youtube.com/live/dQw4w9WgXcQ',
  'youtu.be/dQw4w9WgXcQ',
  'שיר יפה https://youtu.be/dQw4w9WgXcQ',
])('מזהה סרטון: %s', (t) => expect(videoId(t)).toBe('dQw4w9WgXcQ'));

it.each(['', 'שיר', 'https://example.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/@channel', 'https://youtu.be/short'])(
  'דוחה: %s', (t) => expect(videoId(t)).toBeNull());
