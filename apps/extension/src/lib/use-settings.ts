import { useEffect, useState } from 'react';
import { getHealth, onHealthChanged, type HealthState } from './health';
import { DEFAULT_SETTINGS, getSettings, onSettingsChanged, type CaptureSettings } from './settings';

/** 读取采集设置，并在任何地方修改后实时更新 */
export function useCaptureSettings(): CaptureSettings & { loaded: boolean } {
  const [s, setS] = useState<CaptureSettings & { loaded: boolean }>({ ...DEFAULT_SETTINGS, loaded: false });
  useEffect(() => {
    void getSettings().then((v) => setS({ ...v, loaded: true }));
    return onSettingsChanged((v) => setS({ ...v, loaded: true }));
  }, []);
  return s;
}

/** 读取各平台采集健康状况，实时更新 */
export function useHealth(): HealthState {
  const [h, setH] = useState<HealthState>({});
  useEffect(() => {
    void getHealth().then(setH);
    return onHealthChanged(setH);
  }, []);
  return h;
}
