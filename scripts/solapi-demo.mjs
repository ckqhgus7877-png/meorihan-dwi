import { setTimeout as wait } from 'node:timers/promises';
import { solapiSend } from '../server.mjs';

async function relay(env, useEnteredNumber) {
  const origin = new URL(env.MHD_PUBLIC_ORIGIN || 'https://counter-production-7ba8cf32.up.railway.app');
  if (origin.protocol !== 'https:' || origin.username || origin.password) throw new Error('공개 HTTPS 주소를 확인해 주세요.');

  const digits = value => (value || '').replace(/[\s-]/g, '');
  const mobile = /^010\d{8}$/;
  const recipient = digits(env.MHD_TEST_RECIPIENT);
  const sender = digits(env.SOLAPI_SENDER);
  if (!env.SOLAPI_API_KEY || !env.SOLAPI_API_SECRET || !env.MHD_STAFF_KEY || !/^\d{8,12}$/.test(sender)) {
    throw new Error('발표용 설정의 키·시크릿·등록 발신번호를 확인해 주세요.');
  }
  if (!useEnteredNumber && !mobile.test(recipient)) throw new Error('발표용 수신 휴대폰 번호를 확인해 주세요.');

  async function recentMessages() {
    const response = await fetch(new URL('/api/outbox', origin), {
      headers: { Authorization: 'Bearer ' + env.MHD_STAFF_KEY },
      redirect: 'error', signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('공개 테스트 문자함 확인 실패 (' + response.status + ')');
    const messages = await response.json();
    if (!Array.isArray(messages)) throw new Error('공개 테스트 문자함 응답을 확인할 수 없어요.');
    return messages;
  }

  let cursor = (await recentMessages())[0]?.id || 0;
  console.log(useEnteredNumber ? '발표용 문자 연결 대기 중. 새 카드는 화면에 입력한 번호로 보냅니다.' :
    '발표용 문자 연결 대기 중. 지금부터 지정된 휴대폰의 새 손질 카드만 보냅니다.');
  while (true) {
    await wait(2200);
    let messages;
    try {
      messages = await recentMessages();
    } catch (error) {
      console.error(error.message);
      continue;
    }
    for (const message of messages.reverse()) {
      if (!Number.isSafeInteger(message.id) || message.id <= cursor) continue;
      cursor = message.id;
      const to = message.phone;
      if (message.kind !== 'card' || typeof to !== 'string' || !mobile.test(to) ||
          (!useEnteredNumber && to !== recipient) || !/^[A-Za-z0-9_-]{24}$/.test(message.card_id)) continue;
      const link = new URL('/c/' + message.card_id, origin).href;
      try {
        const status = await solapiSend({ to, text: '[머리한 뒤] 손질 안내를 확인해 주세요. ' + link,
          kind: 'card', link }, { ...env, SOLAPI_SENDER: sender, MHD_TEST_RECIPIENT: to }, null);
        console.log('발표 카드 #' + message.id + ' SOLAPI 상태: ' + status);
      } catch {
        console.error('발표 카드 #' + message.id + ' 접수 결과를 확인하지 못했어요. SOLAPI 발송 내역을 확인해 주세요.');
      }
    }
  }
}

relay(process.env, process.argv.includes('--use-entered-number')).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
