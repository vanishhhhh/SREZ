-- Only same-row signals are stored. No dependency on weights, time, media or stock.
CREATE FUNCTION catalog_word_count(title text, body text) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
 SELECT count(DISTINCT word)::integer
 FROM unnest(regexp_split_to_array(lower(left(body,512)), '[^[:alpha:]]+')) word
 WHERE length(word)>=3 AND translate(word,left(word,1),'')<>''
   AND NOT word=ANY(regexp_split_to_array(lower(title),'[^[:alpha:]]+'))
$$;

CREATE FUNCTION catalog_has_material(items text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
 SELECT EXISTS (SELECT FROM unnest(items) material WHERE material ~ '[[:alpha:]]{3}'
   AND translate(lower(trim(material)),left(lower(trim(material)),1),'')<>'')
$$;

ALTER TABLE products
 ADD COLUMN catalog_words integer GENERATED ALWAYS AS (catalog_word_count(name,description)) STORED,
 ADD COLUMN catalog_material boolean GENERATED ALWAYS AS (catalog_has_material(materials)) STORED;

-- Merge the two stable subsequences of a score-ordered prefix. Each cursor
-- moves forward only. Defer a sold-out item only when its block quota is full.
CREATE FUNCTION catalog_guard(ids bigint[], stocked integer[], block_size integer,
 minimum_stocked integer, skip_rows bigint, take_rows integer)
 RETURNS SETOF bigint LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
 a integer := 1;
 s integer := 1;
 n integer := cardinality(ids);
 sold integer := 0;
 chosen bigint;
BEGIN
 IF n<>cardinality(stocked) OR block_size<1 OR minimum_stocked NOT BETWEEN 0 AND block_size
    OR skip_rows<0 OR take_rows<1 THEN
   RAISE EXCEPTION 'invalid catalog guard input';
 END IF;
 FOR pos IN 1..n LOOP
   IF (pos-1)%block_size=0 THEN sold:=0; END IF;
   WHILE a<=n AND stocked[a]=0 LOOP a:=a+1; END LOOP;
   WHILE s<=n AND stocked[s]=1 LOOP s:=s+1; END LOOP;
   IF a>n OR (s<a AND sold<block_size-minimum_stocked) THEN
     chosen:=ids[s]; s:=s+1; sold:=sold+1;
   ELSE
     chosen:=ids[a]; a:=a+1;
   END IF;
   IF pos>skip_rows THEN
     RETURN NEXT chosen;
     IF pos-skip_rows=take_rows THEN RETURN; END IF;
   END IF;
 END LOOP;
END $$;
