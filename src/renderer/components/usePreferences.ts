import { useCallback, useEffect, useState } from 'react';
import {
  defaultPreferences,
  normalizePreferences,
  preferencesKey,
  readPreferences,
  type Preferences,
} from './preferences';
import './preferences.css';

export function usePreferences() {
  const [preferences, setPreferences] = useState(() => readPreferences(localStorage));
  const [preferencesError, setPreferencesError] = useState('');
  const updatePreferences = useCallback((patch: Partial<Preferences>) => {
    setPreferences((current) => normalizePreferences({ ...current, ...patch }, current));
  }, []);
  const resetPreferences = useCallback(() => setPreferences({ ...defaultPreferences }), []);
  useEffect(() => {
    document.documentElement.dataset.theme = preferences.theme;
    document.documentElement.dataset.density = preferences.density;
    try {
      localStorage.setItem(preferencesKey, JSON.stringify(preferences));
      localStorage.setItem('fieldwork-theme', preferences.theme);
      setPreferencesError('');
    } catch {
      setPreferencesError(
        'Preferences could not be saved on this Mac. Changes apply to this window until it closes.',
      );
    }
  }, [preferences]);
  useEffect(() => {
    const receive = (event: StorageEvent) => {
      if (
        event.storageArea === localStorage &&
        (event.key === preferencesKey || event.key === null)
      )
        setPreferences(readPreferences(localStorage));
    };
    window.addEventListener('storage', receive);
    return () => window.removeEventListener('storage', receive);
  }, []);
  return { preferences, preferencesError, updatePreferences, resetPreferences };
}
