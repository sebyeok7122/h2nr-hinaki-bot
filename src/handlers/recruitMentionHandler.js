const { ActionRowBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require('discord.js');
const { ROLE_IDS, RECRUIT_CONFIG } = require('../config/constants');
const { getSetupSession, isCurrentSetupSession, updateSetupSession, logSetup } = require('../services/recruitSetupService');
const processingSessions = new Set();

function getRoomConfig(voiceKind) {
  switch (voiceKind) {
    case 'DUO': return { label: '듀오', maxRooms: RECRUIT_CONFIG.DUO_ROOMS };
    case 'OTHER_GAME': return { label: '종겜', maxRooms: RECRUIT_CONFIG.OTHER_GAME_ROOMS };
    case 'MERCENARY': return { label: '용병', maxRooms: RECRUIT_CONFIG.MERCENARY_ROOMS };
    default: return { label: '스쿼드', maxRooms: RECRUIT_CONFIG.SQUAD_ROOMS };
  }
}

function buildRoomSelect(session) {
  const config = getRoomConfig(session.voiceKind);
  const options = [];
  for (let room = 1; room <= config.maxRooms; room++) {
    options.push(new StringSelectMenuOptionBuilder().setLabel(`${config.label} ${room}번방`).setValue(String(room)));
  }
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`recruit_setup_room:${session.id}`)
    .setPlaceholder(`${config.label}방을 선택해주세요`).addOptions(options);
  return new ActionRowBuilder().addComponents(menu);
}

async function updatePrivateSetup(session, content, components = []) {
  if (!isCurrentSetupSession(session)) {
    logSetup(session, '⚠️ 이전 세션 응답 생략');
    return false;
  }
  const interaction = session.sourceInteraction;
  if (!interaction || typeof interaction.editReply !== 'function') {
    logSetup(session, '❌ 원본 interaction 없음');
    return false;
  }
  await interaction.editReply({ content, components, allowedMentions: { parse: [] } });
  return true;
}

async function deleteMentionMessage(message, session) {
  try {
    if (!message.deleted) await message.delete();
    logSetup(session, '🧹 [구인멘션] 입력 메시지 정리 완료', `메시지 ${message.id}`);
  } catch (error) {
    if (Number(error.code) === 10008) return;
    logSetup(session, '⚠️ [구인멘션] 입력 메시지 삭제 실패', `코드 ${error.code ?? '없음'} · ${error.message}`);
  }
}

async function handleRecruitMentionMessage(message) {
  if (!message.inGuild() || message.author.bot) return false;
  const session = getSetupSession(message.guildId, message.author.id);
  if (!session) return false;
  const content = (message.content || '').trim();
  const memberIds = [...new Set(message.mentions.users.keys())];
  const hasMention = memberIds.length > 0 || /<@!?\d{16,22}>/.test(content);
  // 일반 채팅은 기록하거나 삭제하지 않습니다. 멘션 시도만 진단합니다.
  if (!hasMention) return false;
  if (session.step !== 'AWAITING_MEMBERS') {
    logSetup(session, '↪️ [구인멘션] 멤버 입력 단계 아님');
    return false;
  }
  if (session.channelId !== message.channelId) {
    logSetup(session, '⚠️ [구인멘션] 입력 채널 불일치', `입력 채널 ${message.channelId}`);
    return false;
  }
  const mentionOnly = /^(?:\s*<@!?\d{16,22}>\s*)+$/;
  if (!mentionOnly.test(content) || !memberIds.length) {
    logSetup(session, '❌ [구인멘션] 멘션 형식 불일치 또는 내용 미수신', `메시지 ${message.id} · 멘션 ${memberIds.length}명 · 내용 길이 ${content.length}`);
    // 멘션으로 시작하는 입력에만 안내를 갱신하여 일반 대화 방해를 줄입니다.
    if ((/^<@!?\d{16,22}>/.test(content) || !content) && !processingSessions.has(session.id)) {
      processingSessions.add(session.id);
      try {
        await updatePrivateSetup(session, '❎ 멤버 멘션만 입력해주세요. 글자, 쉼표, 이모지 없이 @멤버를 선택한 후 Enter를 눌러주세요.');
      } catch (error) { logSetup(session, '⚠️ 재입력 안내 실패', `코드 ${error.code ?? '없음'}`); }
      finally { processingSessions.delete(session.id); }
    }
    return false;
  }
  if (processingSessions.has(session.id)) {
    logSetup(session, '⚠️ [구인멘션] 이미 입력 처리 중');
    return true;
  }
  processingSessions.add(session.id);
  logSetup(session, '📥 [구인멘션] 멤버 입력 감지', `${memberIds.length}명 · 메시지 ${message.id}`);
  try {
    if (memberIds.length > session.capacity) {
      logSetup(session, '❌ [구인멘션] 정원 초과', `${memberIds.length}/${session.capacity}명`);
      await updatePrivateSetup(session, `❎ 선택한 멤버가 ${memberIds.length}명인데 정원은 ${session.capacity}명이에요.\n\n정원에 맞게 다시 멘션해주세요.`);
      return true;
    }
    const newbieMemberIds = [];
    let hasMercenary = false;
    for (const userId of memberIds) {
      let member;
      try { member = await message.guild.members.fetch(userId); }
      catch (error) {
        logSetup(session, '❌ [구인멘션] 서버 멤버 조회 실패', `멤버 ${userId} · 코드 ${error.code ?? '없음'}`);
        await updatePrivateSetup(session, `❎ <@${userId}> 님의 서버 정보를 확인할 수 없어요.\n\n서버에 있는 멤버를 다시 멘션해주세요.`);
        return true;
      }
      if (!isCurrentSetupSession(session)) {
        logSetup(session, '⚠️ [구인멘션] 처리 중 세션 변경 또는 만료');
        return true;
      }
      if (member.user.bot) {
        logSetup(session, '❌ [구인멘션] 봇 계정 포함', `멤버 ${userId}`);
        await updatePrivateSetup(session, '❎ 봇 계정은 파티 멤버로 등록할 수 없어요.\n\n멤버를 다시 멘션해주세요.');
        return true;
      }
      if (member.roles.cache.has(ROLE_IDS.NEWBIE)) newbieMemberIds.push(userId);
      if (member.roles.cache.has(ROLE_IDS.MERCENARY)) hasMercenary = true;
    }
    if (session.type === 'NEWBIE') {
      logSetup(session, '🔍 [신입파티] 신입 역할 검사', `신입 ${newbieMemberIds.length}명 · 전체 ${memberIds.length}명`);
      if (!newbieMemberIds.length) {
        logSetup(session, '❌ [신입파티] 신입 역할 보유자 없음', `검사 역할 ${ROLE_IDS.NEWBIE}`);
        await updatePrivateSetup(session, '🌱 신입 파티에는 신입 역할을 가진 멤버가 최소 1명 필요해요.\n\n신입 멤버를 포함해서 다시 멘션해주세요.');
        return true;
      }
    }
    if (session.type === 'MERCENARY' && !hasMercenary) {
      logSetup(session, '❌ [구인멘션] 용병 역할 보유자 없음');
      await updatePrivateSetup(session, '🪖 용병구인에는 용병 역할을 가진 멤버가 최소 1명 필요해요.\n\n용병 멤버를 포함해서 다시 멘션해주세요.');
      return true;
    }
    if (!isCurrentSetupSession(session)) return true;
    const { label } = getRoomConfig(session.voiceKind);
    const mentions = memberIds.map(id => `<@${id}>`).join(' ');
    if (!updateSetupSession(message.guildId, message.author.id, {
      memberIds, newbieMemberIds: session.type === 'NEWBIE' ? newbieMemberIds : [], step: 'AWAITING_ROOM'
    }, session)) {
      logSetup(session, '⚠️ [구인멘션] 저장 전 세션 변경 또는 만료');
      return true;
    }
    try {
      const updated = await updatePrivateSetup(session,
        '👥 **멤버 등록 완료!**\n\n' + `✅ 현재 멤버: ${mentions}\n` +
        `👥 현재 인원: ${memberIds.length} / ${session.capacity}명\n\n` +
        `🔊 사용할 **${label}방**을 선택해주세요.`, [buildRoomSelect(session)]);
      if (!updated) throw new Error('원본 설정 화면 갱신 불가');
    } catch (error) {
      if (session.step === 'AWAITING_ROOM') updateSetupSession(message.guildId, message.author.id, {
        memberIds: [], newbieMemberIds: [], step: 'AWAITING_MEMBERS'
      }, session);
      throw error;
    }
    logSetup(session, '👥 [구인멘션] 멤버 등록 완료', `${memberIds.length}명 등록`);
    await deleteMentionMessage(message, session);
    return true;
  } catch (error) {
    logSetup(session, '❌ [구인멘션] 처리 오류', `코드 ${error.code ?? '없음'} · ${error.message}`);
    return true;
  } finally { processingSessions.delete(session.id); }
}

module.exports = { handleRecruitMentionMessage };
