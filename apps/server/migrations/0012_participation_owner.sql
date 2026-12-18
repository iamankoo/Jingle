-- 0012 (Phase 6/7 closure, OD-17): which tab owns a search, a participant's side of a call and a connection request.
-- `owner_page` is the random page-session id of one tab; `owner_session` is the internal session row id that
-- `session.revoked` names. Neither is content or history: the columns live and die with their rows.

ALTER TABLE matching.match_searches
  ADD COLUMN owner_page    text,
  ADD COLUMN owner_session uuid,
  ADD CONSTRAINT ck_match_searches_owner_page CHECK (char_length(owner_page) <= 64);

ALTER TABLE matching.match_reservations
  ADD COLUMN owner_page    text,
  ADD COLUMN owner_session uuid,
  ADD CONSTRAINT ck_match_reservations_owner_page CHECK (char_length(owner_page) <= 64);

ALTER TABLE social.connection_requests
  ADD COLUMN requester_page    text,
  ADD COLUMN requester_session uuid,
  ADD CONSTRAINT ck_connection_requests_requester_page CHECK (char_length(requester_page) <= 64);
