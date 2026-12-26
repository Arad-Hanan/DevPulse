-- Fills one project with issues and events of the last 29 days. Needs the variables project, issues and events.
-- Each issue gets at least one event. The rest go mostly to a few issues, as in real projects.
CREATE FUNCTION pg_temp.id_at(at timestamptz) RETURNS uuid LANGUAGE sql VOLATILE AS $$
  -- Ordered by time, like the ids that the API creates.
  SELECT (lpad(to_hex((extract(epoch FROM at) * 1000)::bigint), 12, '0') || '7' || substr(md5(random()::text), 1, 3)
    || '8' || substr(md5(random()::text), 1, 15))::uuid
$$;

SELECT setseed(0.5);

CREATE TEMP TABLE seed_event AS
SELECT i,
       now() - interval '29 days' + i * (interval '29 days' / :events) AS at,
       CASE WHEN i % (:events / :issues) = 0 THEN i / (:events / :issues) - 1
            ELSE floor(:issues * power(random(), 4))::int END AS issue
FROM generate_series(1, :events) AS i;

CREATE TEMP TABLE seed_issue AS
SELECT issue, pg_temp.id_at(min(at)) AS id, count(*)::int AS count, min(at) AS first, max(at) AS last
FROM seed_event GROUP BY issue;
CREATE INDEX ON seed_issue (issue);
ANALYZE seed_issue;

INSERT INTO "Issue" (id, "projectId", fingerprint, title, status, count, "firstSeen", "lastSeen", environments)
SELECT id, :'project', md5(issue::text) || md5('x' || issue),
       (ARRAY['TypeError', 'RangeError', 'NetworkError', 'SyntaxError', 'Error'])[1 + issue % 5] || ': '
         || (ARRAY['Cannot read properties of undefined', 'Failed to fetch', 'Unexpected token in answer', 'Timeout while saving'])[1 + issue % 4]
         || ' in ' || (ARRAY['checkout', 'profile', 'search', 'invoice', 'upload', 'calendar', 'settings'])[1 + issue % 7]
         || ' step ' || issue,
       (CASE WHEN issue % 20 = 0 THEN 'IGNORED' WHEN issue % 4 = 0 THEN 'RESOLVED' ELSE 'UNRESOLVED' END)::"IssueStatus",
       count, first, last,
       CASE WHEN issue % 1000 = 999 THEN ARRAY['staging'] WHEN issue % 3 = 0 THEN ARRAY['production', 'staging'] ELSE ARRAY['production'] END
FROM seed_issue;

INSERT INTO "Event" (id, "issueId", message, "stackTrace", browser, url, payload, environment, release, timestamp)
SELECT pg_temp.id_at(at), seed_issue.id, 'Cannot read properties of undefined in step ' || i,
       (SELECT string_agg('    at step' || (i * line % 997) || ' (https://shop.example.com/assets/part-' || (issue % 50) || '.js:' || line || ':' || (i % 5000) || ')', E'\n')
        FROM generate_series(1, 8) AS line),
       'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0', 'https://shop.example.com/page/' || (i % 300),
       jsonb_build_object('user', i % 10000, 'cart', i % 7), 'production', 'shop-' || (i / 100000), at
FROM seed_event JOIN seed_issue USING (issue)
ORDER BY i;
