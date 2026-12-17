# Explore pgvector embeddings

Run a query that returns a `vector`, `halfvec` or `sparsevec` column. Taube shows dimensions and the L2 norm in the grid. The record inspector displays the original vector and a chart of its components. For more than 80 dimensions, each bar shows the largest absolute component in that interval, with its sign preserved.

Here is a read-only example for a database with pgvector on the search path.

```sql
SELECT * FROM (VALUES
  ('Wing',   '[1,0,0]'::vector),
  ('Flight', '[0.9,0.2,0]'::vector),
  ('Pond',   '[0,1,0]'::vector),
  ('Stone',  '[-1,0,0]'::vector)
) AS samples(title, embedding);
```

Select a row, then choose **Neighbors** above the grid. Choose a vector column and a metric. The first readable vector becomes the reference if the selection has no usable embedding. Select a neighbor to change the reference. You can inspect the reference or copy its vector. Ranking uses the displayed page in memory and issues no additional queries.

- **Cosine similarity** compares direction. Higher values are closer. A zero vector has no direction.
- **Euclidean distance** compares the distance between vectors. Smaller values are closer.
- **Inner product** incorporates magnitude and direction. Larger values come first.

The view reports skipped rows with missing values, unreadable embeddings, different dimensions or undefined cosine scores. The chart and scores are for exploration. Values use the text returned by PostgreSQL.

## Search an entire table

In Explorer, right-click a vector column and open **pgvector**. Choose a distance measure to prepare a query for 20 neighbors. Review the SQL and run it with `query_vector` set to the copied vector as a **Value**. The query uses the extension’s operator schema and omits NULL embeddings. Supply the correct dimension and type for the column.

PostgreSQL orders by ascending distance. For cosine, the database returns distance (1 minus similarity). For inner product, it returns the negative inner product. Results can differ from the displayed page when the database searches more rows or uses an approximate index.
