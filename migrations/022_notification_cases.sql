CREATE TABLE notification_cases (
 id text PRIMARY KEY,
 service text NOT NULL,
 environment text NOT NULL,
 correlation_key text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (service, environment, correlation_key)
);

CREATE TABLE incident_cases (
 incident_id text PRIMARY KEY REFERENCES incidents(id),
 case_id text NOT NULL REFERENCES notification_cases(id),
 match_kind text NOT NULL,
 match_value text,
 linked_at timestamptz NOT NULL DEFAULT now(),
 linked_by text
);
