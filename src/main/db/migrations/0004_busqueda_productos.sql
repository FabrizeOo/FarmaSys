-- Índice de búsqueda instantánea de productos (solo local, no se sincroniza).
-- Lo mantiene el dominio de productos (reindexProduct / rebuildSearchIndex): combina datos de
-- products, laboratories y product_barcodes, por eso no usa triggers.
CREATE VIRTUAL TABLE products_fts USING fts5(
  product_id UNINDEXED,
  name,
  dci,
  laboratory,
  codes,
  tokenize = 'unicode61 remove_diacritics 2'
);
