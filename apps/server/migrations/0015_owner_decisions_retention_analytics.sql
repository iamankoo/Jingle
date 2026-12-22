-- 0015: the owner's decisions of 2026-12-22 (OD-12, OD-20, OD-29).
--  * report_reviews.underage_finding: staff's finding on a "suspected underage user" report (OD-12).
--  * administration.metrics_hourly: aggregate, non-identifying activity counts, one row per hour and metric (OD-29).
--  * retention (OD-20): bounded purge functions for reports, sanction history, audit entries and metrics. Each function
--    has the schedule inside it, so the application role can run it but cannot choose what to delete. Nothing here
--    deletes data by itself: the workers call the functions.

ALTER TABLE moderation.report_reviews
  ADD COLUMN underage_finding text NULL,
  ADD CONSTRAINT ck_report_reviews_underage_finding CHECK (underage_finding IN ('credible', 'not_established'));

CREATE TABLE administration.metrics_hourly (
  hour   timestamptz NOT NULL,
  metric text        NOT NULL,
  value  bigint      NOT NULL,
  CONSTRAINT pk_metrics_hourly PRIMARY KEY (hour, metric),
  CONSTRAINT ck_metrics_hourly_metric CHECK (metric ~ '^[a-z][a-z_]{1,39}$'),
  CONSTRAINT ck_metrics_hourly_value CHECK (value >= 0),
  CONSTRAINT ck_metrics_hourly_hour CHECK (hour = date_trunc('hour', hour AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
);
-- A count of events or a total, never a person: no user, session or call identifier can be stored here.
GRANT SELECT, INSERT, UPDATE, DELETE ON administration.metrics_hourly TO jingle_application;
GRANT SELECT ON administration.metrics_hourly TO jingle_readonly;

-- Connection requests are deleted 90 days after they were resolved (OD-20), in bounded batches; their events go with
-- them (ON DELETE CASCADE). The index keeps that scan from reading the whole table.
CREATE INDEX ix_connection_requests_resolved ON social.connection_requests (resolved_at) WHERE resolved_at IS NOT NULL;

-- The audit log: an entry can be deleted only once it is two years old (OD-20). Updates and truncation stay refused for
-- every statement that reaches the trigger. The application role has no DELETE privilege; only the function below
-- deletes, and only expired entries. This protects against the application and against staff. The table owner or a
-- superuser can still switch the trigger off: the hash chain makes that detectable, it does not prevent it.
CREATE OR REPLACE FUNCTION administration.refuse_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.occurred_at < now() - interval '2 years' THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'the audit log is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE FUNCTION administration.purge_expired_audit(batch integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  removed integer;
BEGIN
  IF batch IS NULL OR batch < 1 OR batch > 10000 THEN
    RAISE EXCEPTION 'the batch size must be 1 to 10000';
  END IF;
  DELETE FROM administration.admin_audit_logs
   WHERE audit_id IN (
     SELECT audit_id FROM administration.admin_audit_logs
      WHERE occurred_at < now() - interval '2 years' ORDER BY audit_id LIMIT batch);
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END
$$;

-- Reports, reviews and their timeline one year after the report was resolved; sanction history one year after the
-- sanction ended. A sanction in effect (not lifted, not ended, a warning not yet confirmed) is never selected.
-- Reports of deleted accounts are not treated differently here: that needs a separate decision (OD-19).
CREATE FUNCTION moderation.purge_expired_moderation(batch integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  report_ids   bigint[];
  sanction_ids bigint[];
  removed      integer := 0;
  step         integer;
BEGIN
  IF batch IS NULL OR batch < 1 OR batch > 10000 THEN
    RAISE EXCEPTION 'the batch size must be 1 to 10000';
  END IF;

  SELECT array_agg(report_id) INTO report_ids FROM (
    SELECT report_id FROM moderation.user_reports
     WHERE closed_at IS NOT NULL AND closed_at < now() - interval '1 year'
     ORDER BY closed_at, report_id LIMIT batch) due;
  IF report_ids IS NOT NULL THEN
    -- A sanction keeps its own history: its timeline entries stop pointing at the report, the rest go with it.
    UPDATE moderation.moderation_events SET report_id = NULL
     WHERE report_id = ANY (report_ids) AND sanction_id IS NOT NULL
       AND event_type IN ('sanction_applied', 'sanction_lifted', 'sanction_expired');
    DELETE FROM moderation.moderation_events WHERE report_id = ANY (report_ids);
    DELETE FROM moderation.report_reviews WHERE report_id = ANY (report_ids);
    UPDATE moderation.user_sanctions SET report_id = NULL WHERE report_id = ANY (report_ids);
    DELETE FROM moderation.user_reports WHERE report_id = ANY (report_ids);
    GET DIAGNOSTICS step = ROW_COUNT;
    removed := removed + step;
  END IF;

  SELECT array_agg(sanction_id) INTO sanction_ids FROM (
    SELECT s.sanction_id FROM moderation.user_sanctions s
     WHERE LEAST(
             COALESCE(s.lifted_at, 'infinity'::timestamptz),
             COALESCE(s.ends_at, 'infinity'::timestamptz),
             CASE WHEN s.sanction_type = 'warning' THEN COALESCE(s.acknowledged_at, 'infinity'::timestamptz)
                  ELSE 'infinity'::timestamptz END
           ) < now() - interval '1 year'
       AND NOT EXISTS (SELECT 1 FROM moderation.user_reports r WHERE r.report_id = s.report_id)
       AND NOT EXISTS (SELECT 1 FROM moderation.report_reviews v WHERE v.sanction_id = s.sanction_id)
     ORDER BY s.sanction_id LIMIT batch) due;
  IF sanction_ids IS NOT NULL THEN
    DELETE FROM moderation.moderation_events WHERE sanction_id = ANY (sanction_ids);
    DELETE FROM moderation.user_sanctions WHERE sanction_id = ANY (sanction_ids);
    GET DIAGNOSTICS step = ROW_COUNT;
    removed := removed + step;
  END IF;
  RETURN removed;
END
$$;

REVOKE ALL ON FUNCTION administration.purge_expired_audit(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION moderation.purge_expired_moderation(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION administration.purge_expired_audit(integer) TO jingle_application;
GRANT EXECUTE ON FUNCTION moderation.purge_expired_moderation(integer) TO jingle_application;
