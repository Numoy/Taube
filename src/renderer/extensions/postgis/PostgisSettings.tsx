import type { Preferences } from '../../components/preferences';
import type { ExtensionSettingsProps } from '../types';

export function PostgisSettings({ host }: ExtensionSettingsProps) {
  return (
    <div className="postgis-extension-settings">
      <label className="form-field">
        Default spatial view
        <select
          aria-label="Default spatial view"
          value={host.preferences.mapProjection}
          onChange={(event) =>
            host.updatePreferences?.({
              mapProjection: event.target.value as Preferences['mapProjection'],
            })
          }
        >
          <option value="map">2D Map</option>
          <option value="globe">3D Globe</option>
        </select>
      </label>
      <label className="form-field">
        Spatial map basemap
        <select
          aria-label="Spatial map basemap"
          value={host.preferences.mapBasemap}
          onChange={(event) =>
            host.updatePreferences?.({
              mapBasemap: event.target.value as Preferences['mapBasemap'],
            })
          }
        >
          <option value="offline">Offline vector map (zero network requests)</option>
          <option value="osm">OpenStreetMap</option>
          <option value="carto-light">CARTO Light</option>
          <option value="carto-dark">CARTO Dark</option>
        </select>
      </label>
      <p>
        Offline vector map and 3D Globe render built-in world coastlines locally without external
        requests. Online basemaps fetch map tiles only when selected.
      </p>
    </div>
  );
}
