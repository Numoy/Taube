# Explore PostGIS results

Select a `geometry` or `geography` column in a query, then choose **Map** above the result grid. For a small example on a PostGIS connection, try this query.

```sql
SELECT city, category,
       ST_SetSRID(ST_Point(lon, lat), 4326) AS origin,
       ST_SetSRID(ST_Point(lon + 0.02, lat + 0.01), 4326) AS destination
FROM (VALUES
  ('Munich', 'Station', 11.56, 48.14),
  ('Munich', 'Park',    11.60, 48.16),
  ('Munich', 'Station', 11.63, 48.13)
) AS samples(city, category, lon, lat);
```

Open **Map tools** to overlay **destination** on **origin**. Choose **Color by → category** to group the points. The legend counts shapes, so a row can contribute to multiple layers. For columns with many distinct values, the legend groups additional categories under **Other values**. Click a shape to see its row and layer, then use **Inspect row** to review its other fields.

## Filter and draw

On the 2D map, choose **Filter box** under **Draw**. Click two opposite corners and choose **Filter loaded shapes**. The map shows whole shapes contained in that rectangle on the displayed page. **Clear map filter** restores them. The filter leaves the table, query and export selection unchanged.

Choose **Point**, **Line** or **Polygon** and click to place vertices. Use **Undo** to remove the last vertex and **Clear** to stop drawing. Polygon rings close automatically. **Copy EWKT** includes the displayed SRID when known. For an unknown SRID, **Copy WKT** copies coordinates alone. To save a sketch, review the destination column’s type and SRID, paste the shape into an editable cell, then use the usual Submit and Commit workflow. Drawing itself never writes to the database.

## Coordinate systems

The 2D canvas uses a geographic map for WGS84 and Web Mercator, and a Cartesian plane for other projections. An offline basemap is available. If you choose a network basemap, the provider receives requests for the visible tiles.

**Reproject to WGS84** uses PostGIS on the result’s connection. Taube converts distinct shapes in batches of up to 500 and 2 MiB. The map switches only after every batch succeeds. **Native SRID** returns to the original coordinates. Layers with different SRIDs must be reprojected together before plotting. When the source SRID is unknown, check your data source and supply the correct SRID in SQL first.

Changing the map projection leaves the source values intact. For GeoJSON copies and local exports, select WGS84 geometries such as `ST_Transform(geom, 4326)`. All matching rows can use PostGIS to transform known projections during export. GeoJSON input uses longitude and latitude. Transform it before inserting into a projected column.
