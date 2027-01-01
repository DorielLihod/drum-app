import { beforeAll, describe, expect, it, vi } from 'vitest';
import { lengthText, searchError } from '../src/youtube-search';

beforeAll(() => { vi.stubGlobal('location', { origin: 'https://example.test' }); });

it('אורך הסרטון', () => {
  expect(lengthText('PT3M45S')).toBe('3:45');
  expect(lengthText('PT1H2M3S')).toBe('1:02:03');
  expect(lengthText('PT7S')).toBe('0:07');
  expect(lengthText('P1DT1M')).toBe('24:01:00');
  expect(lengthText('P0D')).toBeUndefined();
  expect(lengthText('')).toBeUndefined();
});

describe('שגיאות חיפוש אומרות מה לעשות', () => {
  const error = (status: number, reason: string, where: 'errors' | 'details') => searchError(status, { error: { [where]: [{ reason }] } });
  it('מפתח, כתובת, שירות כבוי, מכסה', () => {
    expect(error(400, 'API_KEY_INVALID', 'details')).toMatchObject({ badKey: true, message: expect.stringContaining('לא מכיר') });
    expect(error(403, 'API_KEY_HTTP_REFERRER_BLOCKED', 'details').message).toContain('https://example.test/*');
    expect(error(403, 'accessNotConfigured', 'errors')).toMatchObject({ badKey: false, message: expect.stringContaining('Enable') });
    expect(error(403, 'quotaExceeded', 'errors')).toMatchObject({ badKey: false, message: expect.stringContaining('10:00') });
    expect(searchError(429, null).message).toContain('10:00');
    expect(searchError(500, null).message).toContain('500');
  });
});
