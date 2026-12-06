const { randomUUID } = require('node:crypto');
const setupSessions = new Map();
const SESSION_TTL_MS = 10 * 60 * 1000;

function getKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

const LOG_TYPES = {
  GENERAL: '일반구인', RANKED: '경쟁구인', GENERAL_HARD: '일반빡겜',
  RANKED_HARD: '경쟁빡겜', NEWBIE: '신입파티', DUO: '듀오구인',
  OTHER_GAME: '종겜구인', MERCENARY: '용병구인'
};
const LOG_ROOMS = { SQUAD: '스쿼드', DUO: '듀오', OTHER_GAME: '종겜', MERCENARY: '용병' };
function cleanLogName(value) {
  return String(value ?? '').replace(/[\r\n\t\u2028\u2029]/g, ' ').trim();
}
function logUser(guild, id, fallback) {
  const member = guild?.members?.cache?.get(id) || fallback;
  const name = cleanLogName(member?.nickname || member?.nick || member?.displayName || member?.user?.globalName || member?.user?.username || member?.globalName || member?.username);
  return name ? `@${name}` : `ID:${id}`;
}
function logChannel(guild, id, fallback) {
  const name = cleanLogName((guild?.channels?.cache?.get(id) || fallback)?.name);
  return name ? `#${name}` : `ID:${id}`;
}
function logSetup(session, event, details = '') {
  const interaction = session.sourceInteraction;
  const guild = interaction?.guild;
  const creator = logUser(guild, session.userId, interaction?.member || interaction?.user);
  const channel = logChannel(guild, session.channelId, interaction?.channel);
  const type = LOG_TYPES[session.type] || session.type;
  const room = session.roomNumber ? ` · ${LOG_ROOMS[session.voiceKind] || session.voiceKind} ${session.roomNumber}번방` : '';
  const members = session.memberIds?.length && (event.includes('멤버 등록 완료') || event.includes('최종 생성 완료'))
    ? ` · 참가자 ${session.memberIds.map(id => logUser(guild, id)).join(' / ')}` : '';
  const text = `[구인세션] ${event} · ${type} · 구인자 ${creator} · ${channel}${room}${members}`;
  console.log(`${text}${details ? ` · ${details}` : ''} · [사용자 ${session.userId} / 채널 ${session.channelId} / 세션 ${session.id} / 단계 ${session.step}]`);
}

function clearSession(key, session) {
  if (setupSessions.get(key) !== session) return false;
  clearTimeout(session.timer);
  setupSessions.delete(key);
  return true;
}

function createSetupSession({ guildId, userId, type, capacity, voiceKind,
  channelId = null, sourceInteraction = null, gameName = null }) {
  const key = getKey(guildId, userId);
  const previous = setupSessions.get(key);
  const session = {
    id: randomUUID(), guildId, userId, type, capacity, voiceKind,
    channelId, sourceInteraction, gameName,
    step: 'AWAITING_MEMBERS', memberIds: [], newbieMemberIds: [],
    roomNumber: null, hour: null, minute: null, createdAt: Date.now(),
    timer: null
  };
  if (previous) {
    logSetup(previous, '⚠️ 이전 세션 교체', `새 세션 ${session.id}`);
    clearSession(key, previous);
    // 이전 안내 화면은 별도 메시지이며, 이미 진행 중인 DB 생성에는 손대지 않습니다.
    if (previous.sourceInteraction?.editReply && previous.step !== 'CREATING') {
      Promise.resolve().then(() => previous.sourceInteraction.editReply({
        content: '🔄 새 구인 설정을 시작하여 이전 설정이 종료됐어요.', components: [],
        allowedMentions: { parse: [] }
      })).catch(error => logSetup(previous, '⚠️ 이전 안내 갱신 실패', `코드 ${error.code ?? '없음'}`));
    }
  }
  setupSessions.set(key, session);
  session.timer = setTimeout(() => {
    if (setupSessions.get(key) !== session) return;
    if (session.step === 'CREATING') return; // 진행 중인 DB/게시물 생성은 완료될 때 정리
    clearSession(key, session);
    logSetup(session, '⏰ 10분 설정 시간 초과');
  }, SESSION_TTL_MS);
  session.timer.unref?.();
  logSetup(session, '🌱 설정 시작');
  return session;
}

function getSetupSession(guildId, userId) {
  const key = getKey(guildId, userId);
  const session = setupSessions.get(key);
  if (!session) return null;
  if (session.step !== 'CREATING' && Date.now() - session.createdAt > SESSION_TTL_MS) {
    clearSession(key, session);
    logSetup(session, '⏰ 10분 설정 시간 초과');
    return null;
  }
  return session;
}

function getMentionSetupSession(guildId, userId, channelId) {
  const session = getSetupSession(guildId, userId);
  if (!session || session.step !== 'AWAITING_MEMBERS' || session.channelId !== channelId) return null;
  return session;
}

function isCurrentSetupSession(session) {
  return !!session && getSetupSession(session.guildId, session.userId) === session;
}

function updateSetupSession(guildId, userId, values, expectedSession = null) {
  const session = getSetupSession(guildId, userId);
  if (!session || (expectedSession && expectedSession !== session)) return null;
  Object.assign(session, values);
  return session;
}

function deleteSetupSession(guildId, userId, expectedSession = null) {
  const key = getKey(guildId, userId);
  const session = setupSessions.get(key);
  if (!session || (expectedSession && expectedSession !== session)) return false;
  return clearSession(key, session);
}

module.exports = { createSetupSession, getSetupSession, getMentionSetupSession,
  isCurrentSetupSession, updateSetupSession, deleteSetupSession, logSetup };
