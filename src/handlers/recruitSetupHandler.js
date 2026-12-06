const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags } = require('discord.js');
const { getSetupSession, updateSetupSession, deleteSetupSession, logSetup } = require('../services/recruitSetupService');
const { createRecruitment, getRecruitmentSnapshot, setRecruitmentMessageId, deleteRecruitment } = require('../services/recruitService');
const { buildRecruitmentMessage } = require('../ui/recruitMessageBuilder');

const COMPLETE_TITLES = {
  GENERAL: '일반게임 구인', RANKED: '경쟁전 구인', GENERAL_HARD: '일반 빡겜 구인',
  RANKED_HARD: '경쟁 빡겜 구인', NEWBIE: '신입 파티', DUO: '듀오 구인',
  OTHER_GAME: '종겜 구인', MERCENARY: '용병 구인'
};
const ROOM_SETTINGS = {
  SQUAD: { label: '스쿼드', max: 13 }, DUO: { label: '듀오', max: 4 },
  OTHER_GAME: { label: '종겜', max: 8 }, MERCENARY: { label: '용병', max: 3 }
};

function buildDescriptionModal(session) {
  const input = new TextInputBuilder().setCustomId('recruit_description')
    .setLabel('파티 분위기나 원하는 플레이').setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('예: 즐겜 / 마이크 필수 / 한 자리 구해요!').setRequired(true)
    .setMinLength(1).setMaxLength(100);
  return new ModalBuilder().setCustomId(`recruit_setup_description:${session.id}`)
    .setTitle('📝 파티 설명 작성').addComponents(new ActionRowBuilder().addComponents(input));
}
function getCurrentKstTime() {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(11, 16);
}
function logRejected(interaction, session, reason) {
  if (session) logSetup(session, `❌ [구인설정] ${reason}`, `입력 채널 ${interaction.channelId}`);
  else {
    const name = interaction.member?.nickname || interaction.member?.nick || interaction.member?.displayName || interaction.user?.globalName || interaction.user?.username || interaction.user.id;
    const channel = interaction.channel?.name || interaction.channelId;
    const clean = value => String(value).replace(/[\r\n\t\u2028\u2029]/g, ' ');
    console.log(`[구인설정] ❌ ${reason} · 구인자 @${clean(name)} · #${clean(channel)} · [사용자 ${interaction.user.id} / 채널 ${interaction.channelId}]`);
  }
}

async function createRecruitmentFromSession(interaction, session, description) {
  const room = ROOM_SETTINGS[session.voiceKind] || ROOM_SETTINGS.SQUAD;
  let recruitment = null;
  let recruitMessage = null;
  try {
    logSetup(session, '📦 [구인생성] DB 생성 시작');
    recruitment = createRecruitment({
      guildId: interaction.guildId, channelId: session.channelId || interaction.channelId,
      type: session.type, creatorId: interaction.user.id, voiceKind: session.voiceKind,
      voiceRoomNumber: session.roomNumber, gameName: session.gameName || null, description,
      newbieMemberIds: session.newbieMemberIds || [], capacity: session.capacity,
      startTime: getCurrentKstTime(), memberIds: session.memberIds
    });
    const snapshot = getRecruitmentSnapshot(recruitment.id);
    if (!snapshot) throw new Error('생성된 구인 정보를 DB에서 찾을 수 없습니다.');
    logSetup(session, '📦 [구인생성] DB 생성 완료', `구인 ${recruitment.id}`);
    const channel = interaction.channel || await interaction.client.channels.fetch(session.channelId);
    if (!channel || typeof channel.send !== 'function') throw new Error('구인 채널에 메시지를 보낼 수 없습니다.');
    recruitMessage = await channel.send(buildRecruitmentMessage(snapshot, { pingHere: true }));
    logSetup(session, '📨 [구인생성] 게시물 전송 완료', `구인 ${recruitment.id} · 메시지 ${recruitMessage.id}`);
    setRecruitmentMessageId(recruitment.id, recruitMessage.id);
  } catch (error) {
    let safeToRollback = !recruitMessage;
    if (recruitMessage) {
      try { await recruitMessage.delete(); safeToRollback = true; }
      catch (removeError) {
        if (Number(removeError.code) === 10008) safeToRollback = true;
        else console.error(`❌ 구인 ${recruitment?.id} 게시물 정리 실패 (운영진 확인 필요):`, removeError);
      }
    }
    if (recruitment?.id && safeToRollback) {
      try { deleteRecruitment(recruitment.id); }
      catch (rollbackError) { console.error('❌ 구인 DB 정리 실패:', rollbackError); }
    }
    throw error;
  }
  // 실제 구인글과 DB가 완성된 뒤에는 안내 메시지 실패를 생성 실패로 처리하지 않습니다.
  logSetup(session, '✅ [구인생성] 최종 생성 완료', `구인 ${recruitment.id} · 메시지 ${recruitMessage.id}`);
  deleteSetupSession(interaction.guildId, interaction.user.id, session);
  if (session.sourceInteraction) {
    try { await session.sourceInteraction.editReply({
      content: '✅ 구인 설정이 완료되었습니다! 아래 생성 완료 안내를 확인해주세요.', components: []
    }); }
    catch (error) { logSetup(session, '⚠️ 구인 설정 안내 갱신 실패', `코드 ${error.code ?? '없음'} · ${error.message}`); }
  }
  const title = COMPLETE_TITLES[session.type] || '파티 구인';
  try {
    await interaction.editReply({
      content: `✅ **${title} 생성 완료!**\n\n` +
        `👥 현재 인원: ${session.memberIds.length} / ${session.capacity}명\n` +
        `🔊 ${room.label} ${session.roomNumber}번방\n` + `📝 ${description}\n` +
        '⏰ 등록 후 3시간 뒤 자동 종료\n\n' + `[👉 구인글 바로가기](${recruitMessage.url})`
    });
  } catch (error) {
    logSetup(session, '⚠️ 생성 성공 후 안내 실패 (구인 유지)', `구인 ${recruitment.id} · 코드 ${error.code ?? '없음'} · ${error.message}`);
  }
}

async function handleRecruitSetupInteraction(interaction) {
  const customId = interaction.customId || '';
  const oldIds = ['recruit_setup_members', 'recruit_setup_hour', 'recruit_setup_minute', 'recruit_setup_room', 'recruit_setup_description'];
  if (oldIds.includes(customId) && (interaction.isUserSelectMenu() || interaction.isStringSelectMenu() || interaction.isModalSubmit())) {
    await interaction.reply({ content: '🔄 이전 구인 설정 화면이에요. 다시 구인 명령어를 실행해주세요.', flags: MessageFlags.Ephemeral });
    return true;
  }
  if (interaction.isStringSelectMenu() && customId.startsWith('recruit_setup_room:')) {
    const session = getSetupSession(interaction.guildId, interaction.user.id);
    if (!session || customId !== `recruit_setup_room:${session.id}`) {
      logRejected(interaction, session, '이전 방 선택창 또는 세션 만료');
      await interaction.reply({ content: '⏰ 이전 구인 설정이거나 설정 시간이 만료됐어요. 최신 설정을 이용해주세요.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (session.step !== 'AWAITING_ROOM' || !session.memberIds?.length || (session.channelId && session.channelId !== interaction.channelId)) {
      logRejected(interaction, session, '방 선택 단계 또는 채널 불일치');
      await interaction.reply({ content: '❎ 멤버 입력부터 다시 진행해주세요. 이미 설명 창이 열렸다면 그 창을 이용해주세요.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const room = ROOM_SETTINGS[session.voiceKind] || ROOM_SETTINGS.SQUAD;
    const roomNumber = Number(interaction.values[0]);
    if (!Number.isInteger(roomNumber) || roomNumber < 1 || roomNumber > room.max) {
      logRejected(interaction, session, '잘못된 방 번호');
      await interaction.reply({ content: '❎ 올바른 방 번호를 선택해주세요.', flags: MessageFlags.Ephemeral });
      return true;
    }
    // 모달 전송 중 다른 클릭은 차단하고, 전송 후 설명 단계로 변경합니다.
    if (!updateSetupSession(interaction.guildId, interaction.user.id, { roomNumber, step: 'OPENING_DESCRIPTION' }, session)) return true;
    try {
      await interaction.showModal(buildDescriptionModal(session));
      if (session.step === 'OPENING_DESCRIPTION') updateSetupSession(interaction.guildId, interaction.user.id, { step: 'AWAITING_DESCRIPTION' }, session);
      logSetup(session, '🔊 [구인설정] 방 선택 / 설명창 전송 완료', `${room.label} ${roomNumber}번방`);
    } catch (error) {
      if (session.step === 'OPENING_DESCRIPTION') updateSetupSession(interaction.guildId, interaction.user.id, { roomNumber: null, step: 'AWAITING_ROOM' }, session);
      logSetup(session, '❌ [구인설정] 설명창 전송 실패', `코드 ${error.code ?? '없음'} · ${error.message}`);
      if (!interaction.replied && !interaction.deferred) {
        try { await interaction.reply({ content: '❎ 설명창을 열지 못했어요. 방을 다시 선택해주세요.', flags: MessageFlags.Ephemeral }); } catch (_) {}
      }
    }
    return true;
  }
  if (interaction.isModalSubmit() && customId.startsWith('recruit_setup_description:')) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const session = getSetupSession(interaction.guildId, interaction.user.id);
    if (!session || customId !== `recruit_setup_description:${session.id}`) {
      logRejected(interaction, session, '이전 설명창 또는 세션 만료');
      await interaction.editReply('⏰ 이전 구인 설정이거나 설정 시간이 만료됐어요. 최신 설정을 이용해주세요.');
      return true;
    }
    if (session.step === 'CREATING') {
      logRejected(interaction, session, '중복 최종 생성 요청 차단');
      await interaction.editReply('⏳ 이미 구인을 생성 중이에요. 기존 구인글을 확인해주세요.');
      return true;
    }
    if (!['AWAITING_DESCRIPTION', 'OPENING_DESCRIPTION'].includes(session.step) || !session.roomNumber || !session.memberIds?.length || (session.channelId && session.channelId !== interaction.channelId)) {
      logRejected(interaction, session, '설명 제출 단계 또는 채널 불일치');
      await interaction.editReply('❎ 구인 설정 정보가 완성되지 않았어요. 다시 명령어를 실행해주세요.');
      return true;
    }
    const description = interaction.fields.getTextInputValue('recruit_description').trim();
    if (!description) {
      logRejected(interaction, session, '빈 파티 설명');
      updateSetupSession(interaction.guildId, interaction.user.id, { step: 'AWAITING_ROOM' }, session);
      await interaction.editReply('❎ 파티 설명을 한 글자 이상 입력해주세요. 방을 다시 선택해주세요.');
      return true;
    }
    if (!updateSetupSession(interaction.guildId, interaction.user.id, { step: 'CREATING' }, session)) {
      await interaction.editReply('⏰ 구인 설정이 변경됐어요. 최신 설정을 이용해주세요.');
      return true;
    }
    logSetup(session, '📝 [구인설정] 설명 제출 / 최종 생성 시작');
    try { await createRecruitmentFromSession(interaction, session, description); }
    catch (error) {
      logSetup(session, '❌ [구인생성] 최종 생성 실패', `코드 ${error.code ?? '없음'} · ${error.message}`);
      console.error('❌ 구인 생성 실패:', error);
      deleteSetupSession(interaction.guildId, interaction.user.id, session);
      try { await interaction.editReply('❌ 구인 생성 중 오류가 발생했어요. 이미 구인글이 올라왔는지 확인하고, 필요하면 운영진에게 알려주세요.'); }
      catch (replyError) { console.error('❌ 구인 오류 안내 실패:', replyError); }
    }
    return true;
  }
  return false;
}
module.exports = { handleRecruitSetupInteraction };
