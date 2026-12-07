import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
export function seoulDay(time = Date.now()) {
  return new Date(time + 9 * 3600000).toISOString().slice(0, 10);
}

export default function CustomerCalendar({ date, onDate, loadMonth, onCard, labels }) {
  const month = date.slice(0, 7);
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setResult(null);
    loadMonth(month).then(({ cards }) => {
      if (active) setResult({ month, cards });
    }).catch(error => { if (active) setResult({ month, error: error.message }); });
    return () => { active = false; };
  }, [month, loadMonth, retry]);

  const [year, monthNumber] = month.split('-').map(Number);
  const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const state = result?.month === month ? result : null;
  const byDay = new Map();
  for (const card of state?.cards || []) {
    const key = seoulDay(card.createdAt);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(card);
  }
  const cards = byDay.get(date) || [];
  const today = seoulDay();
  function moveMonth(delta) {
    onDate(new Date(Date.UTC(year, monthNumber - 1 + delta, 1)).toISOString().slice(0, 10));
  }

  return <>
    <View style={s.panel}>
      <View style={s.bar}>
        <Pressable accessibilityRole="button" accessibilityLabel="이전 달" style={s.arrow} onPress={() => moveMonth(-1)}><Text style={s.title}>‹</Text></Pressable>
        <Text accessibilityRole="header" style={s.title}>{year}년 {monthNumber}월</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="다음 달" style={s.arrow} onPress={() => moveMonth(1)}><Text style={s.title}>›</Text></Pressable>
      </View>
      <View style={s.week}>{weekdays.map(label => <Text key={label} style={s.weekday}>{label}</Text>)}</View>
      {Array.from({ length: Math.ceil((firstDay + days) / 7) }, (_, week) =>
        <View key={week} style={s.week}>{weekdays.map((label, column) => {
          const n = week * 7 + column - firstDay + 1;
          if (n < 1 || n > days) return <View key={label} style={s.cell} />;
          const key = month + '-' + String(n).padStart(2, '0');
          const count = byDay.get(key)?.length || 0;
          return <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected: key === date }}
            accessibilityLabel={key + (key === today ? ' 오늘' : '') + (count ? ' 카드 ' + count + '건' : '')}
            onPress={() => onDate(key)} style={[s.cell, key === today && s.today, key === date && s.selected]}>
            <Text style={[s.number, key === date && s.light]}>{n}</Text>
            {count > 0 && <View style={s.dot} />}
          </Pressable>;
        })}</View>)}
      <View style={s.footer}><Text style={s.muted}>● 카드 작성일 기준</Text>
        <Pressable accessibilityRole="button" style={s.arrow} onPress={() => onDate(today)}><Text style={s.link}>오늘</Text></Pressable></View>
    </View>
    <Text accessibilityRole="header" style={s.title}>{monthNumber}월 {Number(date.slice(-2))}일 손님 카드</Text>
    {!state ? <ActivityIndicator accessibilityLabel="카드 불러오는 중" /> : state.error ?
      <View style={s.panel}><Text accessibilityLiveRegion="polite">{state.error}</Text><Pressable accessibilityRole="button" style={s.arrow}
        onPress={() => setRetry(value => value + 1)}><Text style={s.link}>다시 불러오기</Text></Pressable></View> :
      cards.length === 0 ? <Text style={s.empty}>이날 작성한 카드가 없어요.</Text> :
        cards.map(card => {
          const unavailable = ['revoked', 'expired'].includes(card.status);
          const status = !unavailable && card.inquiryStatus ? (card.inquiryStatus === 'answered' ? '답변 완료' : '답변할 문의') : labels[card.status];
          const time = new Date(card.createdAt + 9 * 3600000).toISOString().slice(11, 16);
          return <Pressable key={card.id} accessibilityRole="button" style={s.record} onPress={() => onCard(card)}>
            <View style={{ flex: 1, gap: 4 }}><Text style={s.name}>{card.customer || '손님 ' + card.phone.slice(-4)}</Text>
              <Text style={s.muted}>{time} · 휴대폰 끝자리 {card.phone.slice(-4)}</Text></View>
            <Text style={s.link}>{status} ›</Text>
          </Pressable>;
        })}
  </>;
}

const s = StyleSheet.create({
  panel: { backgroundColor: '#fff', borderRadius: 18, padding: 12, gap: 4 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 18, color: '#1F2A33', fontWeight: '700' },
  arrow: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  week: { flexDirection: 'row', gap: 2 },
  weekday: { flex: 1, textAlign: 'center', color: '#4A5560', paddingVertical: 6 },
  cell: { flex: 1, minHeight: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  number: { fontSize: 15, color: '#1F2A33' },
  today: { borderWidth: 1, borderColor: '#65726E' },
  selected: { backgroundColor: '#1F2A33' },
  light: { color: '#fff', fontWeight: '700' },
  dot: { position: 'absolute', bottom: 4, height: 5, width: 5, borderRadius: 3, backgroundColor: '#D78052' },
  footer: { borderTopWidth: 1, borderColor: '#E3E7E9', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  muted: { color: '#4A5560', fontSize: 13 },
  link: { color: '#305D48', fontWeight: '700' },
  empty: { color: '#4A5560', backgroundColor: '#fff', borderRadius: 13, padding: 16 },
  record: { backgroundColor: '#fff', borderRadius: 13, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { fontWeight: '700', color: '#1F2A33', fontSize: 16 }
});
