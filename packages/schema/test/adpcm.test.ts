import { describe, expect, it } from 'vitest';
import { adpcmDecode, adpcmEncode } from '../src/adpcm';

describe('ADPCM（会议听写上传压缩）', () => {
  it('压到约 1/4，解码后采样数不变、波形接近（信噪比 > 20dB）', () => {
    for (const n of [0, 1, 2, 3, 16000, 16001]) {
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) pcm[i] = Math.round(8000 * Math.sin(i / 7) + 3000 * Math.sin(i / 2.3) + (i % 13) * 40);
      const enc = adpcmEncode(pcm);
      const dec = adpcmDecode(enc);
      expect(dec.length).toBe(n);
      if (n < 1000) continue;
      expect(enc.length).toBeLessThan(n * 2 / 3.9);
      let sig = 0;
      let err = 0;
      for (let i = 0; i < n; i++) (sig += pcm[i]! ** 2), (err += (pcm[i]! - dec[i]!) ** 2);
      expect(10 * Math.log10(sig / err)).toBeGreaterThan(20);
    }
  });
});
