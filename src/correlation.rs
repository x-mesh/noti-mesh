use serde_json::Value;
use sqlx::{PgPool, Postgres, Row, Transaction};

/// Selects the case of incident `$1` with the given case fields. A non-null `$2` hides members of other sources.
/// Returns the incident itself and its 99 most recently linked visible members. `members_truncated` counts
/// visible members only, so a client token cannot learn from it that other sources have members.
macro_rules! case_query {
    ($fields:literal) => {
        concat!(
            "SELECT jsonb_build_object(",
            $fields,
            ",'members',visible.members,'members_truncated',visible.total>100) FROM incident_cases own JOIN notification_cases c ON c.id=own.case_id CROSS JOIN LATERAL (SELECT count(*) AS total,coalesce(jsonb_agg(jsonb_build_object('id',m.id,'source',m.source,'service',m.service,'environment',m.environment,'incident_key',m.incident_key,'severity',m.severity,'state',m.state,'owner',m.owner,'created_at',m.created_at,'updated_at',m.updated_at) ORDER BY m.created_at,m.id) FILTER (WHERE m.position<=99),'[]'::jsonb) AS members FROM (SELECT i.*,0 AS position FROM incidents i WHERE i.id=own.incident_id AND ($2::text IS NULL OR i.source=$2) UNION ALL (SELECT i.*,row_number() OVER (ORDER BY member.linked_at DESC,member.incident_id DESC) AS position FROM incident_cases member JOIN incidents i ON i.id=member.incident_id WHERE member.case_id=own.case_id AND member.incident_id<>own.incident_id AND ($2::text IS NULL OR i.source=$2) ORDER BY member.linked_at DESC,member.incident_id DESC LIMIT 100)) m) visible WHERE own.incident_id=$1"
        )
    };
}

pub(crate) async fn case_for_incident(
    db: &PgPool,
    incident_id: &str,
    source: Option<&str>,
) -> Result<Option<Value>, sqlx::Error> {
    sqlx::query_scalar(case_query!(
        "'id',c.id,'service',c.service,'environment',c.environment,'correlation_key',c.correlation_key,'created_at',c.created_at,'updated_at',c.updated_at"
    ))
    .bind(incident_id)
    .bind(source)
    .fetch_optional(db)
    .await
}

pub(crate) async fn admin_case_for_incident(
    db: &PgPool,
    incident_id: &str,
) -> Result<Option<Value>, sqlx::Error> {
    sqlx::query_scalar(case_query!(
        "'id',c.id,'service',c.service,'environment',c.environment,'correlation_key',c.correlation_key,'match_kind',own.match_kind,'match_value',own.match_value,'linked_by',own.linked_by"
    ))
    .bind(incident_id)
    .bind(None::<&str>)
    .fetch_optional(db)
    .await
}

pub(crate) async fn link_explicit_key(
    tx: &mut Transaction<'_, Postgres>,
    incident_id: &str,
    service: &str,
    environment: &str,
    correlation_key: &str,
) -> Result<(), sqlx::Error> {
    let already_linked = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM incident_cases WHERE incident_id=$1)",
    )
    .bind(incident_id)
    .fetch_one(&mut **tx)
    .await?;
    if already_linked {
        return Ok(());
    }

    let case_id = uuid::Uuid::new_v4().to_string();
    let case_id = sqlx::query(
        "INSERT INTO notification_cases(id,service,environment,correlation_key) VALUES($1,$2,$3,$4) ON CONFLICT(service,environment,correlation_key) DO UPDATE SET updated_at=now() RETURNING id",
    )
    .bind(case_id)
    .bind(service)
    .bind(environment)
    .bind(correlation_key)
    .fetch_one(&mut **tx)
    .await?
    .get::<String, _>("id");

    sqlx::query(
        "INSERT INTO incident_cases(incident_id,case_id,match_kind,match_value,linked_by) VALUES($1,$2,'explicit_key',$3,NULL)",
    )
    .bind(incident_id)
    .bind(case_id)
    .bind(correlation_key)
    .execute(&mut **tx)
    .await?;

    Ok(())
}
