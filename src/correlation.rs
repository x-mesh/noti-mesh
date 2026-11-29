use serde_json::Value;
use sqlx::{PgPool, Postgres, Row, Transaction};

pub(crate) async fn case_for_incident(
    db: &PgPool,
    incident_id: &str,
    source: Option<&str>,
) -> Result<Option<Value>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT jsonb_build_object('id',c.id,'service',c.service,'environment',c.environment,'correlation_key',c.correlation_key,'created_at',c.created_at,'updated_at',c.updated_at,'members',coalesce((SELECT jsonb_agg(jsonb_build_object('id',i.id,'source',i.source,'service',i.service,'environment',i.environment,'incident_key',i.incident_key,'severity',i.severity,'state',i.state,'owner',i.owner,'created_at',i.created_at,'updated_at',i.updated_at) ORDER BY i.created_at,i.id) FROM incident_cases member JOIN incidents i ON i.id=member.incident_id WHERE member.case_id=c.id AND ($2::text IS NULL OR i.source=$2)),'[]'::jsonb)) FROM incident_cases own JOIN notification_cases c ON c.id=own.case_id WHERE own.incident_id=$1",
    )
    .bind(incident_id)
    .bind(source)
    .fetch_optional(db)
    .await
}

pub(crate) async fn admin_case_for_incident(
    db: &PgPool,
    incident_id: &str,
) -> Result<Option<Value>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT jsonb_build_object('id',c.id,'service',c.service,'environment',c.environment,'correlation_key',c.correlation_key,'match_kind',own.match_kind,'match_value',own.match_value,'linked_by',own.linked_by,'members',coalesce((SELECT jsonb_agg(jsonb_build_object('id',i.id,'source',i.source,'service',i.service,'environment',i.environment,'incident_key',i.incident_key,'severity',i.severity,'state',i.state,'owner',i.owner,'created_at',i.created_at,'updated_at',i.updated_at) ORDER BY i.created_at,i.id) FROM incident_cases member JOIN incidents i ON i.id=member.incident_id WHERE member.case_id=c.id),'[]'::jsonb)) FROM incident_cases own JOIN notification_cases c ON c.id=own.case_id WHERE own.incident_id=$1",
    )
    .bind(incident_id)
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
