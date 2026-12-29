const $ = (selector) => document.querySelector(selector);
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon = (name) => `<svg class="jk-i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const stateName = {open:'담당 대기',acknowledged:'대응 중',resolved:'해결됨'};
const priorityName = {1:'긴급',2:'높음',3:'보통',4:'낮음'};
const number = (value) => Number(value ?? 0).toLocaleString(window.notiI18n.locale());
const date = (value) => value ? new Date(value).toLocaleString(window.notiI18n.locale(),{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '—';
const fullTime = (value) => value ? new Date(value).toLocaleString(window.notiI18n.locale(),{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,timeZoneName:'short'}) : '시각 정보 없음';
const evidenceTime = (value) => {const seconds=Number(value);return Number.isFinite(seconds)&&seconds>0 ? fullTime(new Date(seconds*1000)) : '시각 정보 없음';};
const relative = (value) => {if (!value) return '—';const minutes = Math.max(0,Math.floor((Date.now()-new Date(value).getTime())/60000));return minutes < 1 ? '방금 전' : minutes < 60 ? `${minutes}분 전` : minutes < 1440 ? `${Math.floor(minutes/60)}시간 전` : `${Math.floor(minutes/1440)}일 전`;};
const badge = (p) => `<span class="priority p${Number(p)}" title="${priorityName[p]}"><i aria-hidden="true"><b></b><b></b><b></b></i>P${Number(p)}</span>`;
const stateBadge = (state) => `<span class="state ${escape(state)}"><i aria-hidden="true"></i>${escape(stateName[state] ?? state)}</span>`;
let token = '';
let modePending = true;
let overview = null;
let flows = [];
let messages = [];
let manualRetries = [];
let items = [];
let view = 'incidents';
let state = 'active';
let offset = 0;
let hasMore = false;
let generation = 0;
let refreshInFlight = 0;
const autoRefreshMilliseconds = 2000;
let detailGeneration = 0;
let clientsGeneration = 0;
let activityGeneration = 0;
let credentialPending = false;
function setCredentialPending(value){credentialPending=value;$('#disconnect').disabled=value;$('#connect-submit').disabled=value;}
let selectedId = null;
let selectedDetail = null;
let selectedTrigger = null;
let updatedAt = null;
let toastTimer;

async function api(path, options = {}, credential = token) {
  let response;
  try {response=await fetch(path,{...options,cache:'no-store',signal:AbortSignal.timeout(15000),headers:{Authorization:`Bearer ${credential}`,...(options.body ? {'Content-Type':'application/json'} : {}),...options.headers}});}
  catch {throw new Error('서버에 연결하지 못했어요. 네트워크와 서버 상태를 확인하세요.');}
  if (!response.ok) {
    const error = new Error(response.status === 401 ? '관리자 토큰이 올바르지 않아요.' : response.status === 503 ? '서버에 관리자 접근이 설정되지 않았거나 요청을 처리할 수 없어요.' : response.status === 409 ? '사건 상태가 바뀌었어요. 최신 상태를 확인한 뒤 다시 지정하세요.' : response.status === 403 ? '이 사건을 담당할 수 있는 그룹의 사용자를 선택하세요.' : `요청을 처리하지 못했어요. (HTTP ${response.status})`);
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}
function message(text) {$('#message').textContent = text;$('#message').hidden = !text;}
function connection(mode) {const node=$('#connection-status');node.className=`connection ${mode}`;node.innerHTML=`<i></i>${mode === 'connected' ? '서버 연결됨' : mode === 'failed' ? '갱신 실패' : '미연결'}`;$('#sidebar-status').textContent = mode === 'connected' ? '관리자 연결됨' : mode === 'failed' ? '마지막 데이터 표시 중' : '연결 대기';}
function toast(text) {clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').hidden=false;toastTimer=setTimeout(()=>{$('#toast').hidden=true;},4500);}
function userName(id) {return overview?.users.find((u)=>u.id===id)?.name ?? id;}
function owner(id) {return id ? `<span class="owner"><span class="avatar" aria-hidden="true">${escape(userName(id).slice(0,1))}</span>${escape(userName(id))}</span>` : '<span class="unassigned">미지정</span>';}
function channelName(channel){return channel==='email'?'메일':channel==='telegram'?'Telegram':channel;}
function channelMode(mode){return {fallback:'Slack 실패 시 대체',parallel:'동시 발송',unacknowledged:'담당자 없을 때 발송'}[mode] ?? mode;}
function channelState(item){if(item.state==='standby')return 'Slack 실패 시 대기';if(item.state==='cancelled')return '발송 취소';if(item.state==='failed')return '발송 실패 · 조치 필요';if(item.state==='sent')return overview?.mock_delivery ? `${channelName(item.channel)} 모의 서버 접수` : item.channel==='email'?'SMTP 서버 접수':'Telegram API 접수';return item.attempts?'재시도 대기':'발송 예정';}
function channelError(value){if(!value)return '';if(value.startsWith('SMTP permanent failure'))return value.replace('SMTP permanent failure','SMTP 영구 거부');if(value.startsWith('SMTP temporary failure'))return value.replace('SMTP temporary failure','SMTP 일시 오류');if(value==='SMTP timeout')return 'SMTP 응답 시간 초과';const known={'primary Slack delivery succeeded':'Slack 게시 성공으로 대체 발송 취소','incident state changed':'사건 상태 변경으로 발송 취소','incident or primary delivery changed':'사건 또는 기본 발송 상태 변경으로 취소','primary operation was cancelled':'이전 발송 작업이 취소됨','destination no longer configured':'설정에서 대상이 제거됨','SMTP delivery failed':'SMTP 전송 실패','Telegram request failed':'Telegram 요청 실패','email provider unavailable':'메일 제공자 설정 없음','Telegram provider unavailable':'Telegram 제공자 설정 없음'};return known[value] ?? value;}
function channelBranches(items){
  if(!items?.length)return '';
  const render=(item)=>`<div class="channel-branch"><span class="channel-branch-line" aria-hidden="true">↳</span><span class="channel-destination"><small>${escape(channelName(item.channel))}</small>${escape(item.destination)}</span><span class="channel-note ${item.state==='failed'?'is-failed':''}"><strong>${escape(channelState(item))}</strong> · ${escape(channelMode(item.mode))}${item.sent_at?` · ${escape(date(item.sent_at))}`:item.state==='pending'?` · 예정 ${escape(date(item.due_at))}`:''}${item.last_error?` · ${escape(channelError(item.last_error))}`:''}${item.provider_message_id?` · 메시지 ${escape(item.provider_message_id)}`:''}</span>${item.state==='failed'&&overview?.administrator?.role==='admin'?`<button class="jk-btn" data-retry-channel="${Number(item.id)}">재시도</button>`:''}</div>`;
  const active=items.filter((item)=>item.state!=='cancelled');const cancelled=items.filter((item)=>item.state==='cancelled');
  return `<div class="channel-branches">${active.map(render).join('')}${cancelled.length?`<details class="channel-cancelled"><summary>취소된 발송 ${number(cancelled.length)}건</summary>${cancelled.map(render).join('')}</details>`:''}</div>`;
}
function renderOverview({preserveSettings=false}={}) {
  if (!overview) return;
  const c=overview.counts;$('#mock-banner').hidden=!overview.mock_delivery;
  $('#admin-name').textContent=overview.administrator?.name ?? (overview.administrator?.identity==='development' ? '개발 모드' : '공유 관리자');
  $('#count-active').textContent=number(c.open+c.acknowledged);$('#count-open').textContent=number(c.open);$('#count-acknowledged').textContent=number(c.acknowledged);$('#count-resolved').textContent=number(c.resolved);$('#nav-count').textContent=number(c.open);
  $('#delivery-view').innerHTML=`<div class="operational-metrics"><article><h2>발송 대기</h2><strong>${number(overview.delivery.pending)}</strong><p>예약된 요약과 재알림을 포함합니다.<br>대체 발송 대기 ${number(overview.delivery.standby)}건</p></article><article><h2>재시도 중</h2><strong>${number(overview.delivery.retrying)}</strong><p>실패 후 재전송을 기다리는 작업입니다.<br>조치가 필요한 실패 ${number(overview.delivery.failed)}건</p></article><article><h2>가장 이른 발송 예정</h2><strong class="time">${escape(date(overview.delivery.oldest_due_at))}</strong><p>예약 시각이 지난 작업은 지연 여부를 확인하세요.</p></article></div><div class="settings-block delivery-info"><h2>전송 실패도 사건의 이력으로</h2><p>사건 상세에서 각 발송 작업의 예정 시각, 재시도 횟수와 마지막 오류를 확인할 수 있어요.</p><div class="settings-row"><div>Slack 전송 제한<small>Slack이 안내한 재시도 시각을 따릅니다.</small></div><span>발송 작업 유지</span></div><div class="settings-row"><div>서버 재시작<small>저장된 예약과 중단된 작업을 이어서 처리합니다.</small></div><span>PostgreSQL에 보관</span></div></div>`;
  $('#delivery-view .delivery-info').insertAdjacentHTML('beforebegin',`<div class="settings-block"><h2>발송 흐름</h2><p>최근 발송 작업 100건입니다. 채널별 접수와 명시적 확인을 구분합니다.</p>${flows.map((f)=>{const d=f.delivery;const cancelled=d.last_error && /^(cancelled|superseded)/.test(d.last_error);const status=d.slack_disabled?'Slack 미사용':cancelled?'취소':d.sent_at?(overview.mock_delivery?'Slack 모의 서버 접수':'Slack 게시 성공'):d.failed_at?'발송 실패 · 조치 필요':d.attempts?'재시도 대기':'발송 대기';return `<div class="settings-row flow-row"><div><button class="incident-title" data-flow-incident="${escape(f.incident_id)}">${escape(f.incident_key)}</button><div class="flow-path" aria-label="발송 경로"><span><small>발신</small>${escape(f.source_name ?? f.service)} / ${escape(f.service)}</span><b aria-hidden="true">→</b><span><small>담당 그룹</small>${escape(d.target ?? '담당 그룹')}</span><b aria-hidden="true">→</b><span><small>Slack 채널</small>${escape(d.slack_disabled?'미사용':d.provider_channel ?? '채널 미확정')}</span></div><p class="flow-result"><strong>${escape(status)}</strong> · 지정 대상 ${(d.target_members ?? []).map((id)=>escape(userName(id))).join(', ') || '기록 없음'} · 멘션 요청 ${d.slack_disabled || cancelled ? '발송 안 함' : !d.sent_at ? '발송 전' : d.mentioned_members===null ? '기록 없음' : (d.mentioned_members ?? []).map((id)=>escape(userName(id))).join(', ') || '없음'} · 메시지 확인 이력 ${number(f.confirmations)}건 ${d.last_error ? `· ${escape(d.last_error)}` : ''}</p>${d.failed_at&&!d.sent_at&&overview.administrator?.role==='admin'?`<button class="jk-btn" data-retry-slack="${Number(d.id)}">Slack 재시도</button>`:''}${channelBranches(f.channels)}</div><span>${escape(date(d.sent_at ?? d.due_at))}</span></div>`;}).join('') || '<p>발송 작업이 없어요.</p>'}</div>`);
  const levelRank={crit:1,error:2,warn:3,info:4};
  $('#messages-view').innerHTML=`<div class="settings-block messages-block"><h2>일반 메시지</h2><p>최근 메시지 100건입니다. 확인은 Slack 버튼을 누른 기록이며 읽음 여부를 뜻하지 않습니다.</p>${messages.map(({message:m,confirmations,channels,duplicate_count})=>{
    const delivery=m.silence_id?'점검 무음으로 보류':m.slack_disabled?'Slack 미사용':m.sent_at?(overview.mock_delivery?'Slack 모의 서버 접수':'Slack 게시'):m.failed_at?'발송 실패':m.attempts?'재시도 대기':'발송 대기';
    const mentions=m.slack_disabled?'발송 안 함':!m.sent_at?m.payload.notify_users?'예정':'없음':m.mentioned_members===null?'기록 없음':(m.mentioned_members ?? []).map((id)=>escape(userName(id))).join(', ') || '없음';
    const actor=(c)=>c.actor_name ?? userName(c.actor);
    const confirmers=[...new Set(confirmations.map(actor))];
    const rank=levelRank[m.level] ?? 4;
    const facts=[['발신',`${escape(m.source_name ?? m.payload.service)} · ${escape(m.payload.service)} · ${escape(m.payload.environment)}`],['경로',`${escape(m.target)} → ${m.silence_id?'점검 무음으로 보류':m.slack_disabled?'Slack 미사용':`Slack ${escape(m.channel)}`}`],['지정 대상',(m.target_members ?? []).map((id)=>escape(userName(id))).join(', ') || '기록 없음'],['멘션',mentions],...channels.map((d)=>[escape(channelName(d.channel)),`${escape(d.destination)} · ${escape(channelState(d))} · ${escape(channelMode(d.mode))}`])];
    return `<article class="message-row level-${rank}"><div class="message-row-main"><div class="message-heading"><span class="priority p${rank}"><i aria-hidden="true"><b></b><b></b><b></b></i>${escape(m.level ?? 'info')}</span><strong>${escape(m.payload.title)}</strong>${duplicate_count ? `<span class="message-repeat">중복 ${number(duplicate_count)}건</span>` : ''}<time class="message-time" datetime="${escape(m.sent_at ?? m.created_at)}">${escape(date(m.sent_at ?? m.created_at))}</time></div><p class="message-body">${escape(m.payload.body)}</p>${m.last_error?`<p class="message-error">${escape(m.last_error)}</p>`:''}<details class="message-detail"><summary class="message-status"><span class="message-delivery ${m.failed_at?'failed':m.sent_at||m.slack_disabled?'sent':'pending'}"><span class="delivery-dot ${m.failed_at?'failed':m.sent_at?'sent':'pending'}" aria-hidden="true"></span>${escape(delivery)}</span><span class="message-confirmed ${confirmers.length?'yes':''}">${confirmers.length?`확인 ${confirmers.map(escape).join(', ')}`:'확인 없음'}</span><span class="message-more">세부 정보${confirmations.length?` · 확인 기록 ${number(confirmations.length)}건`:''}</span></summary><dl class="message-facts">${facts.map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>${confirmations.map((c)=>`<div class="history-item">${escape(actor(c))} · 확인 ${escape(evidenceTime(c.event_ts))}<small>기록 ${escape(date(c.created_at))} · Slack ${escape(c.channel)} · 메시지 ${escape(c.message_ts)}</small><pre>${escape(c.message_snapshot?.text ?? '메시지 본문을 확인할 수 없어요.')}</pre></div>`).join('')}</details></div></article>`;
  }).join('')||'<p>수신한 일반 메시지가 없어요.</p>'}</div>`;
  $('#delivery-view .delivery-info').insertAdjacentHTML('beforebegin',`<div class="settings-block"><h2>일반 메시지 발송</h2><p>최근 메시지 100건입니다.</p>${messages.map(({message:m,confirmations,channels,duplicate_count})=>`<div class="settings-row flow-row"><div><strong>${escape(m.payload.title)}</strong><div class="flow-path" aria-label="발송 경로"><span><small>발신</small>${escape(m.source_name ?? m.payload.service)} / ${escape(m.payload.service)}</span><b aria-hidden="true">→</b><span><small>담당 그룹</small>${escape(m.target)}</span><b aria-hidden="true">→</b><span><small>Slack 채널${m.sent_at||m.slack_disabled?'':' · 예정'}</small>${escape(m.slack_disabled?'미사용':m.channel)}</span></div><p class="flow-result"><strong>${m.silence_id?'점검 무음으로 보류':m.slack_disabled?'Slack 미사용':m.sent_at?(overview.mock_delivery?'Slack 모의 서버 접수':'Slack 게시 성공'):m.failed_at?'발송 실패 · 조치 필요':m.attempts?'재시도 대기':'발송 대기'}</strong> · 지정 대상 ${(m.target_members ?? []).map((id)=>escape(userName(id))).join(', ') || '기록 없음'} · 멘션 요청 ${m.slack_disabled ? '발송 안 함' : !m.sent_at ? m.payload.notify_users ? '예정' : '없음' : m.mentioned_members===null ? '기록 없음' : (m.mentioned_members ?? []).map((id)=>escape(userName(id))).join(', ') || '없음'} · 메시지 확인 이력 ${number(confirmations.length)}건${duplicate_count ? ` · 중복 ${number(duplicate_count)}건 묶음` : ''}${m.last_error ? ` · ${escape(m.last_error)}` : ''}</p>${m.failed_at&&!m.sent_at&&overview.administrator?.role==='admin'?`<button class="jk-btn" data-retry-message="${escape(m.id)}">Slack 재시도</button>`:''}${channelBranches(channels)}</div><span>${escape(date(m.sent_at ?? m.created_at))}</span></div>`).join('') || '<p>발송한 일반 메시지가 없어요.</p>'}</div>`);
  if(manualRetries.length)$('#delivery-view .delivery-info').insertAdjacentHTML('beforebegin',`<div class="settings-block"><h2>수동 재시도 기록</h2><p>최근 100건입니다.</p>${manualRetries.map((r)=>`<div class="settings-row"><div>${escape(({channel:'메일·Telegram',slack_incident:'Slack 사건',slack_message:'Slack 일반 메시지'})[r.target_kind] ?? r.target_kind)} · 발송 ID ${escape(r.target_id)}<small>${escape(r.actor ?? (r.actor_kind==='development'?'개발 모드':'공유 관리자'))}</small></div><span>${escape(fullTime(r.created_at))}</span></div>`).join('')}</div>`);
  if(!preserveSettings){
  const t=overview.timing;
  $('#settings-view').innerHTML=`<div class="settings-block"><h2>담당 그룹</h2><p>서버에서 불러온 현재 설정입니다. 정책을 바꾸려면 서버의 TOML 설정을 수정한 뒤 재시작하세요.</p>${overview.groups.sort((a,b)=>a.name.localeCompare(b.name)).map((g)=>`<div class="settings-row"><div><strong>${escape(g.name)}</strong>${g.name===overview.default_group ? ' <span class="jk-tag jk-tag-mute">기본 그룹</span>' : ''}<small>${g.members.map(escape).join(' · ')}<br>${g.slack_enabled ? `Slack 채널 ${escape(g.channel)}` : 'Slack 사용 안 함'}${g.destinations.length ? `<br>${g.destinations.map((d)=>`${escape(channelName(d.channel))}: ${escape(d.address)} · ${escape(channelMode(d.mode))}`).join('<br>')}` : ''}</small></div><span>예비 담당<br>${escape(g.backup)}</span></div>`).join('')}</div><div class="settings-block"><h2>서비스별 전달 정책</h2><div class="jk-table-wrap" tabindex="0" role="region" aria-label="서비스별 전달 정책"><table class="jk-table settings-table"><thead><tr><th>서비스</th><th>환경</th><th>담당 그룹</th><th>최소 중요도</th></tr></thead><tbody>${overview.routes.map((r)=>`<tr><td>${escape(r.service)}</td><td>${escape(r.environment)}</td><td>${escape(r.group)}</td><td>${badge(r.priority_floor)}</td></tr>`).join('') || '<tr><td colspan="4">등록된 정책이 없어요. 기본 그룹으로 전달합니다.</td></tr>'}</tbody></table></div></div><div class="settings-block"><h2>요약·재알림</h2><div class="settings-row"><div>P1 담당 대기 기한</div><span>${number(t.p1_ack_seconds/60)}분</span></div><div class="settings-row"><div>P2 담당 대기 기한</div><span>${number(t.p2_ack_seconds/60)}분</span></div><div class="settings-row"><div>단계별 재알림 간격</div><span>${number(t.escalation_seconds/60)}분</span></div><div class="settings-row"><div>P3 · P4 묶음 요약</div><span>${number(t.digest_seconds/60)}분</span></div><div class="settings-row"><div>반복 이벤트 요약 간격</div><span>${t.summary_seconds.map((v)=>`${v/60}분`).join(' → ')}</span></div><div class="settings-row"><div>AI 맥락 요약<small>발송 여부와 담당자는 AI가 결정하지 않습니다.</small></div><span>${overview.ai_enabled ? '사용 중' : '사용 안 함'}</span></div></div>`;
  if(overview.slack_test)$('#settings-view').insertAdjacentHTML('afterbegin',`<div class="settings-block slack-settings"><h2>Slack 테스트 설정</h2><p>테스트 알림을 보낼 채널과 담당자를 설정하세요.</p><div id="slack-config"><button class="jk-btn" id="slack-load" type="button">Slack 목록 불러오기</button></div></div>`);  }
}
function renderRows() {
  const groups=['open','acknowledged','resolved'].map((name)=>[name,items.filter((i)=>i.state===name)]).filter(([,rows])=>rows.length);
  const row=(i)=>`<li><button type="button" class="incident-row${i.state==='open'?' is-open':''}" data-incident="${escape(i.id)}" aria-current="${i.id===selectedId}"><span>${badge(i.severity)}</span><span class="incident-row-main"><span class="incident-row-title">${escape(i.incident_key)}</span><span class="incident-meta"><span>${escape(i.service)}</span><span class="env-tag">${escape(i.environment)}</span></span></span><span class="incident-row-side">${stateBadge(i.state)}<span class="incident-row-time">${i.owner?`<span>${escape(userName(i.owner))}</span> · `:''}<time datetime="${escape(i.created_at)}" title="${escape(new Date(i.created_at).toLocaleString(window.notiI18n.locale()))}">${escape(relative(i.created_at))}</time></span></span></button></li>`;
  $('#incident-rows').innerHTML=groups.map(([name,rows])=>`${groups.length>1?`<h3 class="incident-group">${escape(stateName[name])} <b>${number(rows.length)}</b></h3>`:''}<ul class="incident-group-rows">${rows.map(row).join('')}</ul>`).join('');
  $('#incident-rows').hidden=items.length===0;
  $('#empty-state').hidden=items.length>0;
  if (token && !items.length) {
    const filtered=$('#search').value || $('#priority').value || state!=='active';
    $('#empty-state').innerHTML=`<div class="empty-icon">${icon(filtered ? 'search' : 'check')}</div><h2>${filtered ? '조건에 맞는 사건이 없어요' : '지금 대응할 사건이 없어요'}</h2><p>${filtered ? '검색어와 상태·중요도 조건을 바꿔 보세요.' : '새 사건이 수집되면 이 목록에 나타납니다.'}</p><button class="jk-btn" id="empty-reset">${filtered ? '조건 초기화' : '전체 사건 보기'}</button>`;
  }
  $('#previous').disabled=offset===0 || !token;$('#next').disabled=!hasMore || !token;$('#page-number').textContent=`${offset/50+1} 페이지`;
  selectFirstIncident();
  $('#result-count').textContent=token ? items.length ? `${offset+1}–${offset+items.length}번째 사건 · 현재 조건 기준` : '현재 조건에서 0건' : '서버 연결 후 사건을 불러옵니다.';
}
async function refresh({automatic=false}={}) {
  if (!token || (automatic && (refreshInFlight || document.hidden || autoRefreshPaused()))) return;
  const mine=++generation;
  refreshInFlight++;
  if(!automatic){$('#refresh').disabled=true;$('#refresh').setAttribute('aria-busy','true');}
  const params=new URLSearchParams({state,q:$('#search').value,offset:String(offset)});if ($('#priority').value) params.set('priority',$('#priority').value);
  try {
    const wants=(...views)=>!automatic || views.includes(view);
    const skipped=Promise.resolve(null);
    const [data,list,flowData,messageData,retryData]=await Promise.all([api('/v1/admin'),wants('incidents')?api(`/v1/admin/incidents?${params}`):skipped,wants('delivery')?api('/v1/admin/flows'):skipped,wants('messages','delivery')?api('/v1/admin/messages'):skipped,wants('delivery')?api('/v1/admin/retries'):skipped]);
    if(mine!==generation || (automatic && autoRefreshPaused()))return;
    const next=[data,flowData?.items??flows,messageData?.items??messages,retryData?.items??manualRetries,list?.items??items,list?list.has_more:hasMore];
    const changed=JSON.stringify([overview,flows,messages,manualRetries,items,hasMore])!==JSON.stringify(next);
    [overview,flows,messages,manualRetries,items,hasMore]=next;updatedAt=new Date();
    if(changed || !automatic){
      const focusedIncident=automatic && document.activeElement?.dataset?.incident;
      renderOverview({preserveSettings:automatic && view==='settings'});renderRows();
      if(focusedIncident)[...document.querySelectorAll('[data-incident]')].find((button)=>button.dataset.incident===focusedIncident)?.focus();
    }
    if(!automatic && view==='clients' && !credentialPending && $('#new-token')?.hidden!==false)await loadClients();
    message('');connection('connected');$('#updated-at').textContent=`자동 갱신 · ${date(updatedAt)}`;
    if(automatic && selectedId)await refreshDetail();
  } catch(error) {
    if(mine!==generation)return;
    if(error.status===401){disconnect();$('#connect-dialog').showModal();$('#connect-error').textContent=error.message;$('#connect-error').hidden=false;}
    else {message(`${error.message} ${updatedAt ? `마지막 갱신 ${date(updatedAt)}의 데이터를 표시하고 있어요.` : '새로고침으로 다시 시도하세요.'}`);connection('failed');}
  } finally {refreshInFlight--;if(mine===generation){$('#refresh').disabled=!token;$('#refresh').removeAttribute('aria-busy');}}
}
function autoRefreshPaused(){
  if(credentialPending || $('#new-token')?.hidden===false || $('#connect-dialog').open) return true;
  const activePanel=view==='messages'?$('#messages-view'):view==='delivery'?$('#delivery-view'):null;
  return Boolean(activePanel && (activePanel.contains(document.activeElement) || activePanel.querySelector('details[open]')));
}
function canRefreshDetail(){
  const content=$('#detail-content');
  return Boolean(selectedId && selectedDetail && $('#detail-dialog').open && !content.querySelector('details[open]') && (!content.contains(document.activeElement) || document.activeElement.id==='detail-close'));
}
async function refreshDetail(){
  if(!canRefreshDetail())return;
  const id=selectedId, mine=++detailGeneration;
  try{
    const data=await api(`/v1/admin/incidents/${encodeURIComponent(id)}`);
    if(mine!==detailGeneration || selectedId!==id || !canRefreshDetail() || JSON.stringify(data)===JSON.stringify(selectedDetail))return;
    const scroll=$('#detail-dialog').scrollTop, bodyScroll=$('#detail-content .detail-body')?.scrollTop ?? 0, restoreClose=document.activeElement.id==='detail-close';
    selectedDetail=data;renderDetail(data);$('#detail-dialog').scrollTop=scroll;
    if($('#detail-content .detail-body'))$('#detail-content .detail-body').scrollTop=bodyScroll;
    if(restoreClose)$('#detail-close')?.focus({preventScroll:true});
  }catch(error){if(mine===detailGeneration && selectedId===id)message(`사건 상세를 자동 갱신하지 못했어요. ${error.message}`);}
}
setInterval(()=>refresh({automatic:true}),autoRefreshMilliseconds);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh({automatic:true});});
{const select=$('#lang-select');const docs=()=>{const link=document.querySelector('a.nav-item[href^="/admin/api"]');if(link)link.href=`/admin/api?lang=${window.notiI18n.lang}`;};select.value=window.notiI18n.lang;docs();select.addEventListener('change',()=>{window.notiI18n.set(select.value);docs();});window.addEventListener('noti-lang',()=>{setView(view);refresh();if(selectedId)refreshDetail();});}
{const select=$('#theme-select');select.value=window.notiTheme?.get() ?? 'system';select.addEventListener('change',()=>window.notiTheme?.set(select.value));}
// On narrow screens the menu scrolls sideways; keep the selected item inside the visible strip.
function revealNav(button){const nav=button?.parentElement;if(!nav||nav.scrollWidth<=nav.clientWidth)return;const item=button.getBoundingClientRect(),strip=nav.getBoundingClientRect();if(item.left>=strip.left&&item.right<=strip.right)return;nav.scrollTo({left:nav.scrollLeft+item.left-strip.left-(strip.width-item.width)/2,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});}
function setView(next) {
  view=next;
  if(view!=='incidents' && $('#detail-dialog').open && $('#detail-dialog').dataset.mode==='inline'){detailGeneration++;selectedId=null;selectedDetail=null;$('#detail-dialog').close();}
  const info={incidents:['사건','지금 대응이 필요한 사건부터 확인하세요.','01'],delivery:['발송 현황','예약과 재시도 상태를 확인하세요.','02'],messages:['일반 메시지','사건으로 묶지 않는 메시지의 전달과 확인을 살펴보세요.','02'],clients:['클라이언트 토큰','서비스별 전송 토큰을 관리하세요.','03'],silences:['점검 무음','점검·배포 시간 동안 서비스 알림을 보류하세요.','03'],settings:['담당 그룹·정책','누구에게, 어떤 기준으로 전달하는지 확인하세요.','04']}[view];
  $('#page-title').textContent=info[0];$('#page-description').textContent=info[1];$('#breadcrumb-current').textContent=info[0];$('#section-index').textContent=info[2];document.title=`${info[0]} · noti-mesh`;
  for(const button of document.querySelectorAll('[data-view]')){const active=button.dataset.view===view;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');}
  revealNav(document.querySelector(`.sidebar [data-view="${view}"]`));
  for(const name of ['incidents','messages','delivery','clients','silences','settings'])$(`#${name==='incidents'?'incident':name}-view`).hidden=name!==view;
  if(token && view==='clients' && !credentialPending && $('#new-token')?.hidden!==false) loadClients();
  if(token && view==='silences') loadSilences();
  $('#evidence-panel').hidden=!(token && view==='delivery');
  if(token)refresh({automatic:true});
  selectFirstIncident();
  if(!token && view!=='incidents')$(`#${view}-view`).innerHTML=modePending?'<div class="settings-block" role="status"><h2>서버 상태를 확인하고 있어요</h2></div>':'<div class="settings-block"><h2>서버 연결이 필요해요</h2><p>상단의 서버 연결 버튼으로 관리자 토큰을 입력하세요.</p></div>';
}
function closeDetail(){const id=selectedId;detailGeneration++;selectedId=null;selectedDetail=null;$('#detail-dialog').close();markSelected();const selector=view==='delivery'?'[data-flow-incident]':view==='clients'?'[data-token-incident]':'[data-incident]';const current=[...document.querySelectorAll(selector)].find((node)=>(node.dataset.flowIncident ?? node.dataset.tokenIncident ?? node.dataset.incident)===id);(current ?? (selectedTrigger?.isConnected ? selectedTrigger : $('#main'))).focus();}
const inlineDetail=matchMedia('(min-width: 1101px)');
// The incident view keeps the detail beside the list on wide screens; other views and narrow screens use the full-height modal.
function showDetailSurface(){
  const dialog=$('#detail-dialog'), mode=view==='incidents' && inlineDetail.matches ? 'inline' : 'modal', host=mode==='inline' ? $('#incident-pane') : document.body;
  if(dialog.open && dialog.dataset.mode===mode && dialog.parentElement===host)return;
  if(dialog.open)dialog.close();
  host.append(dialog);dialog.dataset.mode=mode;
  // show() moves focus into the dialog; the pane sits beside the list, so focus stays where the user was.
  if(mode==='inline'){const keep=document.activeElement;dialog.show();keep?.focus?.({preventScroll:true});}else dialog.showModal();
}
function selectFirstIncident(){const first=document.querySelector('#incident-rows [data-incident]');if(token && first && !selectedId && view==='incidents' && inlineDetail.matches)openDetail(first.dataset.incident);}
function markSelected(){for(const node of document.querySelectorAll('#incident-rows [data-incident]'))node.setAttribute('aria-current',String(node.dataset.incident===selectedId));}
inlineDetail.addEventListener('change',()=>{if(selectedId && $('#detail-dialog').open)showDetailSurface();else selectFirstIncident();});
function detailFrame(content){$('#detail-content').innerHTML=content;$('#detail-close')?.addEventListener('click',closeDetail);}
async function openDetail(id,trigger=null) {
  const mine=++detailGeneration;selectedId=id;if(trigger)selectedTrigger=trigger;
  detailFrame(`<div class="detail-head"><div class="detail-top"><span class="eyebrow">INCIDENT DETAIL</span><button id="detail-close" class="jk-btn-ghost" aria-label="사건 상세 닫기">${icon('close')}</button></div><h2 id="detail-title">사건 불러오는 중</h2></div><div class="detail-body" role="status">이벤트와 발송 이력을 불러오고 있어요.</div>`);
  showDetailSurface();markSelected();
  try {const data=await api(`/v1/admin/incidents/${encodeURIComponent(id)}`);if(mine!==detailGeneration || selectedId!==id)return;selectedDetail=data;renderDetail(data);}
  catch(error){if(mine!==detailGeneration)return;detailFrame(`<div class="detail-head"><div class="detail-top"><span class="eyebrow">INCIDENT DETAIL</span><button id="detail-close" class="jk-btn-ghost" aria-label="사건 상세 닫기">${icon('close')}</button></div><h2 id="detail-title">상세를 불러오지 못했어요</h2></div><div class="detail-body"><p class="form-error" role="alert">${escape(error.message)}</p><button id="retry-detail" class="jk-btn">다시 시도</button></div>`);$('#retry-detail').addEventListener('click',()=>openDetail(id));}
}
function sourceLink(value){try{const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return '';return `<a href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">원본 열기 ↗</a>`;}catch{return '';}}
function eventRow(e){return `<li><strong>${e.recovered ? '복구 확인' : `P${Number(e.severity)} 이벤트 수집`}</strong>${e.error_code ? `<p>${escape(e.error_code)}</p>` : ''}${e.summary ? `<p>${escape(e.summary)}</p>` : ''}${e.source_url ? `<p>${sourceLink(e.source_url)}</p>` : ''}<p>${escape(e.event_id)} · 순번 ${number(e.sequence)}</p><time datetime="${escape(e.occurred_at)}">발생 ${escape(fullTime(e.occurred_at))} · 접수 ${e.received_at ? escape(fullTime(e.received_at)) : '기록 없음'}</time></li>`;}
function caseSection(caseData, incident){
  if(!caseData)return `<section class="detail-section case-section"><h3>연결된 사건</h3><p class="detail-note">연결 정보가 없어요. 이 사건은 다른 사건과 묶이지 않았습니다.</p></section>`;
  const manual=caseData.match_kind==='manual_detach' || String(caseData.correlation_key ?? '').toLowerCase().startsWith('manual:');
  const members=Array.isArray(caseData.members) ? caseData.members : [];
  const evidence=manual ? '수동 분리' : caseData.match_kind==='explicit_key' ? '자동 key 연결' : (caseData.match_kind ?? '연결 근거 없음');
  const key=manual ? `<details class="case-key"><summary>진단용 연결 key 보기</summary><code translate="no">${escape(caseData.correlation_key)}</code></details>` : `<p class="case-key"><span>연결 key</span><code translate="no">${escape(caseData.correlation_key)}</code></p>`;
  const actor=caseData.linked_by ? `<p class="detail-note">연결한 관리자: <span translate="no">${escape(caseData.linked_by)}</span></p>` : '';
  const countNote=members.length===1 ? '<p class="detail-note">이 연결에는 현재 사건만 있습니다.</p>' : members.length ? '' : '<p class="detail-note">표시할 연결 사건이 없어요.</p>';
  const truncatedNote=caseData.members_truncated ? '<p class="detail-note">연결된 사건이 많아 현재 사건과 최근에 연결된 사건만 표시합니다.</p>' : '';
  const detach=overview.administrator?.role==='admin' ? `<button class="jk-btn" id="detach-case" type="button" data-case-id="${escape(caseData.id)}">잘못 연결됨 · 분리</button>` : '';
  return `<section class="detail-section case-section"><div class="case-heading"><div><h3>연결된 사건</h3><p class="case-evidence"><strong>${escape(evidence)}</strong>${manual ? ' · 이 사건은 별도 case로 분리되었습니다.' : ' · 같은 서비스와 환경의 correlation key를 기준으로 연결했습니다.'}</p></div>${detach}</div>${key}${actor}${countNote}${truncatedNote}<ul class="case-members">${members.map((member)=>{const current=member.id===incident.id;return `<li class="case-member${current?' is-current':''}"><div class="case-member-main"><strong>${current?'현재 사건 · ':''}<span translate="no">${escape(member.incident_key)}</span></strong><span translate="no">${escape(member.source)} · ${escape(member.service)} / ${escape(member.environment)}</span></div><div class="case-member-state">${badge(member.severity)}${stateBadge(member.state)}</div></li>`;}).join('')}</ul></section>`;
}
function renderDetail(data){
  const i=data.incident;
  const route=overview.routes.find((r)=>r.service===i.service && r.environment===i.environment);
  const group=route?.group ?? overview.default_group;
  const eligible=new Set([group,overview.groups.find((g)=>g.name===group)?.backup,overview.default_group].filter(Boolean).flatMap((name)=>overview.groups.find((g)=>g.name===name)?.members ?? []));
  const users=overview.users.filter((u)=>eligible.has(u.name)).sort((a,b)=>a.name.localeCompare(b.name));
  const cases=caseSection(data.case,i);
  detailFrame(`<div class="detail-head"><div class="detail-top"><span class="eyebrow">INCIDENT DETAIL</span><button id="detail-close" class="jk-btn-ghost" aria-label="사건 상세 닫기">${icon('close')}</button></div><h2 id="detail-title">${escape(i.incident_key)}</h2><div class="detail-sub">${badge(i.severity)}${stateBadge(i.state)}<span>${escape(i.service)} / ${escape(i.environment)}</span></div></div><div class="detail-body">${i.state==='open' && overview.administrator?.role==='viewer' ? '<p class="detail-note">읽기 전용 계정입니다. 담당자 지정은 관리자에게 요청하세요.</p>' : i.state==='open' ? `<form id="assign-form" class="assign-box"><h3>이 사건의 담당자를 정하세요</h3><p>담당자를 지정하면 재알림이 멈춥니다.<br>해결 상태는 발신 시스템의 복구 이벤트로 확인합니다.</p><label for="assign-user">담당자</label><div class="assign-controls"><select id="assign-user" class="jk-select" required>${users.map((u)=>`<option value="${escape(u.name)}">${escape(u.name)}</option>`).join('')}</select><button class="jk-btn jk-btn-primary" id="assign-submit" ${users.length ? '' : 'disabled'}>담당자 지정</button></div><p id="assign-error" class="form-error" role="alert" hidden></p></form>` : `<p class="detail-note state-note">${i.state==='resolved' ? '복구가 확인되어 사건이 해결됐어요.' : `${escape(userName(i.owner))} 님이 대응 중이에요. 복구가 확인되면 해결 상태로 바뀝니다.`}</p>`}<section class="detail-section"><h3>사건 정보</h3><dl class="detail-grid"><div><dt>담당자</dt><dd>${owner(i.owner)}</dd></div><div><dt>누적 이벤트</dt><dd>${number(i.count)}건</dd></div><div><dt>최초 발생</dt><dd>${escape(date(i.created_at))}</dd></div><div><dt>마지막 변경</dt><dd>${escape(date(i.updated_at))}</dd></div><div><dt>담당 그룹</dt><dd>${escape(group)}${i.policy_snapshot?.unclassified ? ' · 미분류 전달' : ''}</dd></div><div><dt>다음 재알림</dt><dd>${escape(date(i.next_escalation))}</dd></div><div><dt>발신 클라이언트</dt><dd>${escape(i.source_name ?? i.source)}</dd></div><div><dt>중요도 판단</dt><dd>발신 P${Number(i.policy_snapshot?.source_severity ?? i.severity)} → 적용 P${Number(i.severity)}</dd></div></dl></section>${i.silence_id?'<p class="detail-note silence-note">점검 무음으로 알림을 보류하고 있어요. 무음이 끝날 때 사건이 열려 있으면 그때 알립니다.</p>':''}<section class="detail-section"><h3>회고 초안</h3><p class="detail-note">수신·발송·담당·확인 기록으로 시간순 타임라인과 회고 양식을 만듭니다. 원인과 후속 조치는 직접 작성하세요.</p><div class="report-actions"><button id="report-copy" type="button" class="jk-btn">초안 복사</button><button id="report-download" type="button" class="jk-btn">Markdown 받기</button></div></section><section class="detail-section"><h3>AI 맥락 요약</h3>${i.ai_summary?.text ? `<div class="ai-note">${escape(i.ai_summary.text)}</div><p class="detail-note">AI가 작성한 보조 정보입니다. 아래 원본 이벤트와 함께 확인하세요.</p>` : `<p class="detail-note">${i.ai_error ? '요약 생성에 실패했어요. 규칙에 따른 알림과 담당자 지정은 계속할 수 있어요.' : overview.ai_enabled ? '아직 요약이 없어요. 생성된 요약은 다음 조회에 표시됩니다.' : '현재 서버에서 AI 요약을 사용하지 않아요.'}</p>`}</section><section class="detail-section"><h3>이벤트 타임라인 <span class="detail-note">최근 ${data.events.length}건 · 최신 순</span></h3><ol class="timeline">${data.events.slice(0,6).map(eventRow).join('')}</ol>${data.events.length>6 ? `<details class="older-events"><summary>이전 이벤트 ${number(data.events.length-6)}건 더 보기</summary><ol class="timeline">${data.events.slice(6).map(eventRow).join('')}</ol></details>` : ''}</section><section class="detail-section"><h3>발송 이력 <span class="detail-note">최근 ${data.deliveries.length}건</span></h3>${data.deliveries.map((d)=>`<div class="history-item ${d.last_error && !d.sent_at ? 'error' : ''}"><strong>${d.slack_disabled ? 'Slack 미사용' : d.sent_at ? d.last_error?.startsWith('cancelled') || d.last_error?.startsWith('superseded') ? '예약 취소' : overview.mock_delivery?'Slack 모의 서버 접수':'Slack 게시 성공' : d.failed_at ? '발송 실패 · 조치 필요' : d.attempts ? '재시도 대기' : '발송 예정'}</strong> · ${escape(d.target ?? group)}${d.provider_channel ? ` → Slack ${escape(d.provider_channel)}` : ''}<small>${escape(date(d.sent_at ?? d.due_at))} · 재시도 ${number(d.attempts)}회${d.last_error ? `<br>${escape(d.last_error)}` : ''}</small>${d.failed_at&&!d.sent_at&&overview.administrator?.role==='admin'?`<button class="jk-btn" data-retry-slack="${Number(d.id)}">Slack 재시도</button>`:''}</div>`).join('') || '<p class="detail-note">발송 기록이 없어요.</p>'}</section><section class="detail-section"><h3>메일·Telegram 발송 이력</h3>${data.channels.length ? channelBranches(data.channels) : '<p class="detail-note">메일·Telegram 발송 기록이 없어요.</p>'}<p class="detail-note">메일과 Telegram의 수신함 도착·읽음은 확인할 수 없습니다.</p></section><section class="detail-section"><h3>명시적 확인</h3>${data.confirmations.map((c)=>`<div class="history-item">${escape(c.actor_name ? `${c.actor_name} (${c.actor})` : userName(c.actor))} · 확인 버튼<small>확인 ${escape(evidenceTime(c.event_ts))} · 기록 ${escape(date(c.created_at))} · Slack ${escape(c.channel)} · 메시지 ${escape(c.message_ts)}</small><details class="confirmation-detail"><summary>확인 시점 메시지 보기</summary><pre>${escape(c.message_snapshot?.text ?? '메시지 본문을 확인할 수 없어요.')}</pre></details></div>`).join('') || '<p class="detail-note">아직 확인한 사람이 없어요. 읽음 여부는 알 수 없습니다.</p>'}</section><section class="detail-section"><h3>담당자 지정 기록</h3>${data.actions.map((a)=>`<div class="history-item">${escape(userName(a.actor))}<small>${escape(date(a.created_at))} · ${a.id.startsWith('admin:') ? a.initiator ? `${escape(a.initiator)} 관리자가 지정` : '관리자 화면에서 지정' : 'Slack에서 담당'}</small></div>`).join('') || '<p class="detail-note">아직 담당 기록이 없어요.</p>'}</section>${data.related.length ? `<section class="detail-section"><h3>연결된 사건</h3><p class="detail-note">상관관계 ID가 같은 사건입니다. 원인과 결과 관계를 뜻하지는 않습니다.</p>${data.related.map((r)=>`<button class="related-button" data-related="${escape(r.id)}">${badge(r.severity)} ${escape(r.incident_key)}<span class="detail-note"> · ${escape(r.service)}</span></button>`).join('')}</section>` : ''}</div>`);
  $('#detail-content .detail-section')?.insertAdjacentHTML('afterend',cases);
  const report=async()=>{let response;try{response=await fetch(`/v1/admin/incidents/${encodeURIComponent(i.id)}/report?offset_minutes=${-new Date().getTimezoneOffset()}`,{cache:'no-store',signal:AbortSignal.timeout(15000),headers:{Authorization:`Bearer ${token}`}});}catch{throw new Error('서버에 연결하지 못했어요. 네트워크와 서버 상태를 확인하세요.');}if(!response.ok)throw new Error(`회고 초안을 만들지 못했어요. (HTTP ${response.status})`);return response.text();};
  $('#report-copy').addEventListener('click',async(event)=>{const button=event.currentTarget;button.disabled=true;try{const text=report();
    // Safari allows a clipboard write after a fetch only when the item receives the pending promise.
    if(window.ClipboardItem)await navigator.clipboard.write([new ClipboardItem({'text/plain':text.then((value)=>new Blob([value],{type:'text/plain'}))})]);else await navigator.clipboard.writeText(await text);toast('회고 초안을 복사했어요.');}catch(error){toast(error.message.startsWith('회고')||error.message.startsWith('서버')?error.message:'클립보드에 복사하지 못했어요. Markdown 받기를 이용하세요.');}finally{button.disabled=false;}});
  $('#report-download').addEventListener('click',async(event)=>{const button=event.currentTarget;button.disabled=true;try{const url=URL.createObjectURL(new Blob([await report()],{type:'text/markdown'}));const link=document.createElement('a');link.href=url;link.download=`incident-${i.id.slice(0,8)}-report.md`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){toast(error.message);}finally{button.disabled=false;}});
  $('#assign-form')?.addEventListener('submit',async(event)=>{
    event.preventDefault();const actor=$('#assign-user').value;const button=$('#assign-submit');button.disabled=true;button.textContent='지정 중…';$('#assign-error').hidden=true;
    try{await api(`/v1/admin/incidents/${encodeURIComponent(i.id)}/ack`,{method:'POST',body:JSON.stringify({actor,sequence:i.sequence})});toast(`${actor} 님을 담당자로 지정했어요.`);await refresh();if(selectedId===i.id)await openDetail(i.id);}
    catch(error){if(selectedId!==i.id)return;$('#assign-error').textContent=error.message;$('#assign-error').hidden=false;if(error.status===409){const retry=document.createElement('button');retry.type='button';retry.className='jk-btn';retry.textContent='최신 상태 확인';retry.addEventListener('click',()=>openDetail(i.id));$('#assign-error').append(document.createElement('br'),retry);}button.disabled=false;button.textContent='담당자 지정';}
  });
  $('#detach-case')?.addEventListener('click',async(event)=>{
    const button=event.currentTarget, expectedCaseId=button.dataset.caseId;
    if(!confirm(window.notiI18n.t('이 사건을 연결에서 분리할까요? 사건 상태와 전달 이력은 바뀌지 않습니다.')))return;
    button.disabled=true;button.textContent='분리 중…';
    try{
      await api(`/v1/admin/incidents/${encodeURIComponent(i.id)}/case/detach`,{method:'POST',body:JSON.stringify({expected_case_id:expectedCaseId})});
      toast('사건을 별도 연결로 분리했어요.');
      await refresh();
      if(selectedId===i.id)await openDetail(i.id);
    }catch(error){
      if(error.status===409){toast('연결 상태가 바뀌었어요. 최신 정보를 불러왔습니다.');if(selectedId===i.id)await openDetail(i.id);}
      else{toast(error.status===403 ? '권한이 없어 사건을 분리할 수 없어요.' : `분리하지 못했어요. ${error.message}`);if(button.isConnected){button.disabled=false;button.textContent='잘못 연결됨 · 분리';}}
    }
  });
  for(const button of document.querySelectorAll('[data-related]'))button.addEventListener('click',()=>openDetail(button.dataset.related));
}
function disconnect(){token='';generation++;detailGeneration++;clientsGeneration++;activityGeneration++;overview=null;items=[];hasMore=false;updatedAt=null;offset=0;selectedId=null;selectedDetail=null;if($('#detail-dialog').open)$('#detail-dialog').close();$('#detail-content').replaceChildren();$('#admin-token').value='';$('#admin-name').textContent='운영 관리자';$('#refresh').disabled=true;$('#disconnect').hidden=true;$('#connect-open').textContent='서버 연결';for(const id of ['count-active','count-open','count-acknowledged','count-resolved','nav-count'])$(`#${id}`).textContent='—';$('#empty-state').innerHTML=`<div class="empty-icon">${icon('layers')}</div><h2>사건의 맥락을 한곳에서</h2><p>서버에 연결하면 수집된 사건과<br>담당 상태를 확인할 수 있어요.</p><button class="jk-btn jk-btn-primary" id="empty-connect">서버 연결</button>`;renderRows();connection('');message('');$('#updated-at').textContent='아직 갱신하지 않음';$('#mock-banner').hidden=true;$('#delivery-view').replaceChildren();$('#settings-view').replaceChildren();$('#clients-view').replaceChildren();setView('incidents');}
$('#connect-form').addEventListener('submit',async(event)=>{event.preventDefault();const candidate=$('#admin-token').value;if(credentialPending || (token && candidate!==token && $('#new-token')?.hidden===false)){$('#connect-error').textContent='표시된 토큰을 먼저 복사한 뒤 복사 완료를 눌러 주세요.';$('#connect-error').hidden=false;return;}$('#connect-submit').disabled=true;$('#connect-submit').textContent='연결 중…';$('#connect-error').hidden=true;try{await api('/v1/admin',{},candidate);if(token && token!==candidate){clientsGeneration++;activityGeneration++;$('#clients-view').replaceChildren();overview=null;}token=candidate;$('#admin-token').value='';$('#connect-dialog').close();$('#disconnect').hidden=false;$('#connect-open').textContent='연결 관리';await refresh();toast('운영 서버에 연결했어요.');}catch(error){$('#connect-error').textContent=error.message;$('#connect-error').hidden=false;$('#admin-token').focus();}finally{$('#connect-submit').disabled=credentialPending;$('#connect-submit').textContent='연결';}});
$('#disconnect').addEventListener('click',()=>{if($('#new-token')?.hidden===false && !confirm(window.notiI18n.t('표시된 토큰을 다시 볼 수 없습니다. 연결을 해제할까요?')))return;disconnect();$('#connect-dialog').close();toast('서버 연결을 해제했어요.');});
$('#connect-dialog').addEventListener('close',()=>{$('#admin-token').value='';});
$('#refresh').addEventListener('click',()=>{refresh();if(selectedId)openDetail(selectedId);});
for(const button of document.querySelectorAll('[data-view]'))button.addEventListener('click',()=>setView(button.dataset.view));
for(const button of document.querySelectorAll('[data-state]'))button.addEventListener('click',()=>{state=button.dataset.state;offset=0;for(const node of document.querySelectorAll('[data-state]'))node.setAttribute('aria-pressed',String(node===button));refresh();});
function resetFilters(nextState='active'){$('#search').value='';$('#priority').value='';state=nextState;offset=0;for(const node of document.querySelectorAll('[data-state]'))node.setAttribute('aria-pressed',String(node.dataset.state===state));refresh();}
$('#filter-form').addEventListener('submit',(event)=>{event.preventDefault();offset=0;refresh();});$('#priority').addEventListener('change',()=>{offset=0;refresh();});$('#reset-filters').addEventListener('click',()=>resetFilters());
$('#previous').addEventListener('click',()=>{offset=Math.max(0,offset-50);refresh();});$('#next').addEventListener('click',()=>{offset+=50;refresh();});
async function retryDelivery(button){if(!confirm(window.notiI18n.t('이 발송을 다시 시도할까요? 다른 채널로 이미 전달됐을 수 있습니다.')))return;const incident=selectedId;const path=button.dataset.retryChannel?`channel-deliveries/${encodeURIComponent(button.dataset.retryChannel)}`:button.dataset.retrySlack?`slack-deliveries/${encodeURIComponent(button.dataset.retrySlack)}`:`messages/${encodeURIComponent(button.dataset.retryMessage)}`;button.disabled=true;try{await api(`/v1/admin/${path}/retry`,{method:'POST'});toast('발송을 다시 시도합니다.');await refresh();if(incident && selectedId===incident)await openDetail(incident);}catch(error){toast(error.message);if(button.isConnected)button.disabled=false;}}
for(const selector of ['#delivery-view','#detail-content'])$(selector).addEventListener('click',(event)=>{const button=event.target.closest('[data-retry-channel],[data-retry-slack],[data-retry-message]');if(button)retryDelivery(button);});
$('#delivery-view').addEventListener('click',(event)=>{const trigger=event.target.closest('[data-flow-incident]');if(trigger)openDetail(trigger.dataset.flowIncident,trigger);});
$('#incident-rows').addEventListener('click',(event)=>{const trigger=event.target.closest('[data-incident]');if(trigger)openDetail(trigger.dataset.incident,trigger);});
$('#empty-state').addEventListener('click',(event)=>{if(event.target.closest('#empty-reset'))resetFilters($('#search').value || $('#priority').value || state!=='active' ? 'active' : '');if(event.target.closest('#empty-connect'))$('#connect-dialog').showModal();});
$('#detail-dialog').addEventListener('cancel',(event)=>{event.preventDefault();closeDetail();});
$('#detail-dialog').addEventListener('click',(event)=>{if(event.target===$('#detail-dialog')){const r=event.target.getBoundingClientRect();if(event.clientX<r.left || event.clientX>r.right || event.clientY<r.top || event.clientY>r.bottom)closeDetail();}});

fetch('/v1/admin-mode',{cache:'no-store'}).then((response)=>{if(!response.ok)throw new Error('server unavailable');return response.json();}).then((mode)=>{modePending=false;document.querySelectorAll('[aria-controls="connect-dialog"]').forEach((button)=>button.hidden=mode.development);if(mode.development){token='development';refresh();}else if(view!=='incidents')setView(view);}).catch(()=>{modePending=false;document.querySelectorAll('[aria-controls="connect-dialog"]').forEach((button)=>button.hidden=false);connection('failed');message('서버 상태를 확인하지 못했어요. 연결을 확인한 뒤 다시 시도하세요.');if(view!=='incidents')setView(view);});

{const day=(offset)=>{const d=new Date(Date.now()+offset*86400000);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};$('#evidence-from').value=day(-29);$('#evidence-to').value=day(0);}
$('#evidence-form').addEventListener('submit',async(e)=>{e.preventDefault();const button=e.submitter ?? e.currentTarget.querySelector('[type=submit]');button.disabled=true;$('#evidence-error').hidden=true;try{const query=new URLSearchParams({from:$('#evidence-from').value,to:$('#evidence-to').value,offset_minutes:String(-new Date().getTimezoneOffset())});let response;try{response=await fetch(`/v1/admin/evidence.csv?${query}`,{cache:'no-store',signal:AbortSignal.timeout(30000),headers:{Authorization:`Bearer ${token}`}});}catch{throw new Error('서버에 연결하지 못했어요. 네트워크와 서버 상태를 확인하세요.');}if(response.status===422)throw new Error('시작일이 종료일보다 늦지 않게, 92일 이내로 고르세요.');if(!response.ok)throw new Error(`CSV를 만들지 못했어요. (HTTP ${response.status})`);const url=URL.createObjectURL(await response.blob());const link=document.createElement('a');link.href=url;link.download=`noti-mesh-evidence-${$('#evidence-from').value}-${$('#evidence-to').value}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('CSV를 내려받았어요.');}catch(error){$('#evidence-error').textContent=error.message;$('#evidence-error').hidden=false;}finally{button.disabled=false;}});
async function loadSilences(){
 const area=$('#silences-view');
 try{const data=await api('/v1/admin/silences');if(view!=='silences')return;const readOnly=overview?.administrator?.role==='viewer';const services=[...new Set((overview?.routes ?? []).map((r)=>r.service))].sort();
 const status=(s)=>s.cancelled_at?`취소 ${escape(date(s.cancelled_at))}${s.cancelled_by?` (${escape(s.cancelled_by)})`:''}`:s.active?'진행 중':'종료';
 area.innerHTML=`<div class="settings-block"><h2>점검 무음 시작</h2><p>무음 중에 열린 사건은 기록만 하고, 무음이 끝날 때 아직 열려 있으면 그때 알립니다. 무음 중에 해결된 사건과 일반 메시지는 보내지 않습니다. 무음 전에 알린 사건의 해결 알림은 그대로 보냅니다.${readOnly?' 현재 계정은 읽기 전용입니다.':''}</p><form id="silence-form" class="silence-form"><label class="jk-label" for="silence-service">서비스</label><input class="jk-input" id="silence-service" list="silence-services" maxlength="256" required ${readOnly?'disabled':''}><datalist id="silence-services">${services.map((v)=>`<option value="${escape(v)}">`).join('')}</datalist><label class="jk-label" for="silence-environment">환경 (비우면 모든 환경)</label><input class="jk-input" id="silence-environment" maxlength="256" placeholder="production" ${readOnly?'disabled':''}><label class="jk-label" for="silence-minutes">기간</label><select class="jk-select" id="silence-minutes" ${readOnly?'disabled':''}>${[[30,'30분'],[60,'1시간'],[120,'2시간'],[240,'4시간'],[480,'8시간'],[1440,'24시간']].map(([v,l])=>`<option value="${v}" ${v===60?'selected':''}>${l}</option>`).join('')}</select><label class="jk-label" for="silence-reason">사유</label><input class="jk-input" id="silence-reason" maxlength="500" required placeholder="DB 정기 점검" ${readOnly?'disabled':''}><button class="jk-btn jk-btn-primary" type="submit" ${readOnly?'disabled':''}>지금부터 무음</button></form><p id="silence-error" class="form-error" role="alert" hidden></p></div><div class="settings-block"><h2>무음 기록</h2>${data.items.map((s)=>`<div class="settings-row"><div><strong>${escape(s.service)} / ${escape(s.environment ?? '모든 환경')}</strong><small>${escape(s.reason)} · ${escape(date(s.starts_at))} ~ ${escape(date(s.ends_at))} · 작성 ${escape(s.created_by)}<br>${status(s)} · 보류 중 사건 ${Number(s.held_incidents)}건 · 보류한 메시지 ${Number(s.held_messages)}건</small></div><span>${s.active && !readOnly?`<button class="jk-btn" data-cancel-silence="${escape(s.id)}">지금 종료</button>`:''}</span></div>`).join('')||'<p>무음 기록이 없어요.</p>'}</div>`;
 $('#silence-form').addEventListener('submit',async(e)=>{e.preventDefault();const button=e.submitter ?? e.currentTarget.querySelector('[type=submit]');button.disabled=true;$('#silence-error').hidden=true;try{await api('/v1/admin/silences',{method:'POST',body:JSON.stringify({service:$('#silence-service').value,environment:$('#silence-environment').value||null,minutes:Number($('#silence-minutes').value),reason:$('#silence-reason').value})});toast('점검 무음을 시작했어요.');await loadSilences();}catch(error){$('#silence-error').textContent=error.status===422?'서비스와 사유를 입력하세요.':error.message;$('#silence-error').hidden=false;button.disabled=false;}});
 for(const button of area.querySelectorAll('[data-cancel-silence]'))button.addEventListener('click',async()=>{if(!confirm(window.notiI18n.t('무음을 지금 종료할까요? 보류 중인 열린 사건은 곧 알립니다.')))return;button.disabled=true;try{await api(`/v1/admin/silences/${encodeURIComponent(button.dataset.cancelSilence)}/cancel`,{method:'POST',body:'{}'});toast('무음을 종료했어요.');await loadSilences();}catch(error){toast(error.message);button.disabled=false;}});
 }catch(error){if(view!=='silences')return;area.innerHTML=`<div class="settings-block"><h2>무음 기록을 불러오지 못했어요</h2><p class="form-error" role="alert">${escape(error.message)}</p></div>`;}
}
async function loadClients(){
 const mine=++clientsGeneration;const area=$('#clients-view');area.innerHTML='<div class="settings-block" role="status">토큰 목록을 불러오는 중이에요.</div>';
 try{const data=await api('/v1/admin/tokens');if(mine!==clientsGeneration||view!=='clients')return;const readOnly=overview?.administrator?.role==='viewer';area.innerHTML=`<div class="settings-block"><h2>클라이언트 토큰 발급</h2><p>발급한 토큰은 한 번만 표시됩니다. 지정한 서비스의 이벤트만 보낼 수 있습니다.${readOnly ? ' 현재 계정은 읽기 전용입니다.' : ''}</p><form id="token-form"><label class="jk-label" for="client-name">클라이언트 이름</label><input class="jk-input" id="client-name" maxlength="128" required ${readOnly?'disabled':''}><label class="jk-label" for="client-service">서비스 식별자</label><input class="jk-input" id="client-service" maxlength="256" required ${readOnly?'disabled':''}><button class="jk-btn jk-btn-primary" type="submit" ${readOnly?'disabled':''}>토큰 생성</button></form><div id="new-token" hidden><p>지금 토큰을 복사하세요. 다시 표시할 수 없습니다.</p><code id="new-token-value"></code><p>Slack Incoming Webhook을 쓰던 발신자는 아래 URL로 바꾸면 됩니다. 환경은 <code>?environment=</code>로 지정하며 기본값은 production입니다.</p><code id="new-token-hook"></code><div><button id="token-saved" type="button" class="jk-btn">복사 완료</button></div></div><p id="token-error" class="form-error" role="alert" hidden></p></div><div class="settings-block"><h2>발급된 토큰</h2>${data.items.map((t)=>`<div class="settings-row"><div><strong>${escape(t.name)}</strong><small>${escape(t.service)} · 생성 ${escape(date(t.created_at))} · 마지막 교체 ${escape(date(t.rotated_at))} · 마지막 사용 ${escape(date(t.last_used_at))}<br>${(t.audit ?? []).slice(0,3).map((a)=>`${{created:'발급',rotated:'교체',revoked:'폐기'}[a.action]} ${escape(date(a.created_at))} (${a.actor_kind==='unknown'?'작업자 정보 없음':a.actor_kind==='development'?'개발 모드':a.actor_kind==='named_admin'?escape(a.actor):'공유 관리자'})`).join(' · ')}</small></div><span><button class="jk-btn" data-activity="${escape(t.id)}">전송 이력</button> ${t.revoked_at?'폐기됨':readOnly?'읽기 전용':`<button class="jk-btn" data-rotate="${escape(t.id)}">교체</button> <button class="jk-btn" data-revoke="${escape(t.id)}">폐기</button>`}</span></div>`).join('')||'<p>발급된 토큰이 없어요.</p>'}</div><div id="client-activity" class="settings-block" hidden></div>`;
 $('#token-saved').addEventListener('click',()=>{$('#new-token-value').textContent='';$('#new-token-hook').textContent='';$('#new-token').hidden=true;loadClients();});
 $('#token-form').addEventListener('submit',async(e)=>{e.preventDefault();const button=e.submitter;button.disabled=true;setCredentialPending(true);try{const result=await api('/v1/admin/tokens',{method:'POST',body:JSON.stringify({name:$('#client-name').value,service:$('#client-service').value})});$('#new-token').hidden=false;$('#new-token-value').textContent=result.token;$('#new-token-hook').textContent=`${location.origin}/hooks/slack/${result.token}`;button.disabled=true;toast('토큰을 복사한 뒤 복사 완료를 눌러 주세요.');}catch(error){$('#token-error').textContent=error.message;$('#token-error').hidden=false;button.disabled=false;}finally{setCredentialPending(false);}});
 for(const button of area.querySelectorAll('[data-activity]'))button.addEventListener('click',async()=>{button.disabled=true;const request=++activityGeneration;const panel=$('#client-activity');panel.hidden=false;panel.innerHTML='<h2>전송 이력</h2><p role="status">이력을 불러오고 있어요.</p>';try{const result=await api(`/v1/admin/tokens/${encodeURIComponent(button.dataset.activity)}/activity`);if(request!==activityGeneration||!panel.isConnected||view!=='clients')return;panel.innerHTML=`<h2>전송 이력</h2><p>최대 100건을 표시합니다. 접수 시각이 있는 기록은 최신순이며, 거부된 요청은 포함하지 않습니다.</p>${result.items.map((entry)=>`<div class="settings-row"><div>${entry.kind==='event'?`<button class="incident-title" data-token-incident="${escape(entry.reference_id)}">${escape(entry.title)}</button>`:`<strong>${escape(entry.title)}</strong>`}<small>${entry.kind==='event'?'장애 이벤트':'일반 메시지'} · ${escape(entry.event_id)}<br>접수 ${entry.received_at?escape(fullTime(entry.received_at)):'시각 기록 없음'}${entry.occurred_at?` · 발생 ${escape(fullTime(entry.occurred_at))}`:''}</small></div></div>`).join('')||'<p>접수한 기록이 없어요.</p>'}`;for(const trigger of panel.querySelectorAll('[data-token-incident]'))trigger.addEventListener('click',()=>openDetail(trigger.dataset.tokenIncident,trigger));panel.scrollIntoView({block:'nearest'});}catch(error){if(request!==activityGeneration||!panel.isConnected||view!=='clients')return;panel.innerHTML=`<h2>전송 이력</h2><p class="form-error" role="alert">${escape(error.message)}</p>`;}finally{button.disabled=false;}});
 for(const button of area.querySelectorAll('[data-rotate]'))button.addEventListener('click',async()=>{if(!$('#new-token').hidden){toast('표시된 토큰을 먼저 복사한 뒤 복사 완료를 눌러 주세요.');return;}if(!confirm(window.notiI18n.t('토큰을 교체하면 기존 토큰이 즉시 작동을 멈춥니다. 교체할까요?')))return;button.disabled=true;setCredentialPending(true);try{const result=await api(`/v1/admin/tokens/${encodeURIComponent(button.dataset.rotate)}/rotate`,{method:'POST'});$('#new-token').hidden=false;$('#new-token-value').textContent=result.token;$('#new-token-hook').textContent=`${location.origin}/hooks/slack/${result.token}`;$('#token-form button').disabled=true;toast('새 토큰을 복사한 뒤 복사 완료를 눌러 주세요.');}catch(error){toast(error.message);button.disabled=false;}finally{setCredentialPending(false);}});
 for(const button of area.querySelectorAll('[data-revoke]'))button.addEventListener('click',async()=>{if(!$('#new-token').hidden){toast('표시된 토큰을 먼저 복사한 뒤 복사 완료를 눌러 주세요.');return;}if(!confirm(window.notiI18n.t('이 토큰을 폐기할까요? 클라이언트의 전송이 중단됩니다.')))return;button.disabled=true;try{await api(`/v1/admin/tokens/${encodeURIComponent(button.dataset.revoke)}/revoke`,{method:'POST'});await loadClients();}catch(error){toast(error.message);button.disabled=false;}});
 }catch(error){if(mine!==clientsGeneration||view!=='clients')return;area.innerHTML=`<div class="settings-block"><p class="form-error">${escape(error.message)}</p><button id="reload-clients" class="jk-btn">다시 시도</button></div>`;$('#reload-clients').addEventListener('click',loadClients);}
}

$('#settings-view').addEventListener('click', async (event)=>{
  if(event.target.id!=='slack-load')return;
  const panel=$('#slack-config'), button=event.target;
  button.disabled=true;button.textContent='불러오는 중…';
  try{
    const data=await api('/v1/admin/slack-test');
    if(!panel.isConnected)return;
    panel.innerHTML=`<div class="slack-workspace"><span>연결된 워크스페이스</span><strong>${escape(data.workspace)}</strong></div><form id="slack-test-form"><div class="slack-fields"><div class="slack-field"><label class="jk-label" for="slack-channel">발송 채널</label><select id="slack-channel" class="jk-select" aria-describedby="slack-channel-help" required><option value="">채널을 선택하세요</option>${data.channels.map((c)=>`<option value="${escape(c.id)}" ${c.id===data.selected_channel?'selected':''}>#${escape(c.name)}</option>`).join('')}</select><p id="slack-channel-help">${data.channels.length?'봇이 참가한 채널만 표시합니다.':'표시할 채널이 없어요. Slack에서 봇을 초대해 주세요.'}${data.private_available?'':' 비공개 채널에는 groups:read 권한이 필요합니다.'}</p></div><div class="slack-field"><label class="jk-label" for="slack-user">담당 사용자</label><select id="slack-user" class="jk-select" aria-describedby="slack-user-selected slack-user-help" required><option value="">담당자를 선택하세요</option>${data.users.map((u)=>`<option value="${escape(u.id)}" ${u.id===data.selected_user?'selected':''}>${escape(u.name)} (${escape(u.id)})</option>`).join('')}</select><p id="slack-user-selected" class="slack-selected-user" hidden></p><p id="slack-user-help">사건을 맡을 담당자입니다. 메시지 확인은 다른 사용자도 할 수 있어요.</p></div></div><div class="slack-form-footer"><button class="jk-btn jk-btn-primary" type="submit">설정 저장</button><p>저장 후 서버를 다시 시작하면 적용됩니다.</p></div><p id="slack-test-result" role="status" aria-live="polite" hidden></p></form>`;
    const selected=panel.querySelector('#slack-user-selected');
    const user=panel.querySelector('#slack-user');
    if(user.value){selected.textContent=`선택: ${user.selectedOptions[0].textContent}`;selected.hidden=false;}
  }catch(error){
    if(!panel.isConnected)return;
    panel.innerHTML=`<p class="form-error" role="alert">목록을 불러오지 못했어요. Slack 앱의 channels:read·users:read 권한과 설치 상태를 확인하세요.</p><button class="jk-btn" id="slack-load" type="button">다시 시도</button>`;
  }
});
$('#settings-view').addEventListener('submit',async(event)=>{
  if(event.target.id!=='slack-test-form')return;
  event.preventDefault();
  const form=event.target, button=form.querySelector('button'), result=form.querySelector('#slack-test-result');
  button.disabled=true;button.textContent='저장 중…';result.hidden=true;
  try{
    await api('/v1/admin/slack-test',{method:'POST',body:JSON.stringify({channel_id:form.querySelector('#slack-channel').value,user_id:form.querySelector('#slack-user').value})});
    if(!form.isConnected)return;
    result.className='slack-result success';result.textContent='설정을 저장했어요. 서버를 다시 시작하면 적용됩니다.';result.hidden=false;
  }catch(error){
    if(!form.isConnected)return;
    result.className='slack-result error';result.textContent='저장하지 못했어요. 선택한 값과 서버 상태를 확인한 뒤 다시 시도하세요.';result.hidden=false;
  }finally{if(button.isConnected){button.disabled=false;button.textContent='설정 저장';}}
});
$('#settings-view').addEventListener('change',(event)=>{
  if(!event.target.closest('#slack-test-form'))return;
  if(event.target.id==='slack-user'){
    const selected=$('#slack-user-selected');
    selected.hidden=!event.target.value;
    selected.textContent=event.target.value?`선택: ${event.target.selectedOptions[0].textContent}`:'';
  }
  const result=$('#slack-test-result');
  if(result)result.hidden=true;
});
