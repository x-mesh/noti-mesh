CREATE TABLE case_link_audit (
 id bigserial PRIMARY KEY,
 incident_id text NOT NULL REFERENCES incidents(id),
 from_case_id text NOT NULL,
 to_case_id text NOT NULL,
 action text NOT NULL CHECK (action IN ('detached')),
 actor_kind text NOT NULL CHECK (actor_kind IN ('shared_admin','named_admin','development')),
 actor text,
 created_at timestamptz NOT NULL DEFAULT now()
);
