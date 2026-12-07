import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

const pageSize = 20;
const filters = [['all', '전체 고객'], ['failed', '카드 발송 실패']];
const activityFilters = [['all', '전체 이력'], ['sales', '방문·매출'], ['cards', '카드·문의']];
const paymentLabels = { card: '카드', cash: '현금', transfer: '계좌이체' };
export const unnamed = '이름 미등록';

function seoul(time) {
  return new Date(time + 9 * 3600000).toISOString();
}

function day(time) {
  const stamp = seoul(time);
  return Number(stamp.slice(5, 7)) + '월 ' + Number(stamp.slice(8, 10)) + '일';
}

function historyDate(stamp) {
  return stamp.slice(0, 4) + '년 ' + Number(stamp.slice(5, 7)) + '월 ' + Number(stamp.slice(8, 10)) + '일';
}

function statusOf(card, labels) {
  if (card.status === 'failed') return { text: labels.failed, failed: true };
  if (!['expired', 'revoked'].includes(card.status) && card.inquiryStatus) {
    return { text: card.inquiryStatus === 'answered' ? '답변 완료' : '답변할 문의' };
  }
  return { text: labels[card.status] };
}

function emptyText(term, filter) {
  if (term && filter === 'failed') return '‘' + term + '’ 손님 중 발송 실패한 카드가 있는 손님이 없어요.';
  if (term) return '‘' + term + '’에 맞는 손님이 없어요. 이름이나 번호 끝 4자리를 확인해 주세요.';
  if (filter === 'failed') return '발송 실패한 카드가 있는 손님이 없어요.';
  return '등록된 고객이 없어요.';
}

// Loads page 1 for a new key, or re-reads every loaded page when the same key comes back (after a card detail),
// so the list stays in place while statuses refresh. The loaded list lives in App so it survives screen changes.
function usePagedList({ listKey, fetchPage, snapshot, onSnapshot, field, idOf }) {
  const [phase, setPhase] = useState('loading');
  const [failure, setFailure] = useState('');
  const [more, setMore] = useState({ state: 'idle', error: '' });
  const [retry, setRetry] = useState(0);
  const reload = useCallback(() => setRetry(value => value + 1), []);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const moreRequest = useRef(null);

  useEffect(() => {
    let active = true;
    const kept = latest.current?.key === listKey ? latest.current : null;
    setPhase(kept ? 'refreshing' : 'loading');
    setFailure('');
    setMore({ state: 'idle', error: '' });
    (async () => {
      const items = new Map();
      let last;
      for (let page = 1; page <= (kept?.page || 1); page++) {
        last = await fetchPage(page);
        for (const item of last[field]) items.set(idOf(item), item);
        if (!last.hasMore) break;
      }
      if (!active) return;
      onSnapshot({ key: listKey, items: [...items.values()], page: last.page, total: last.total, hasMore: last.hasMore, head: last.customer });
      setPhase('ready');
    })().catch(error => {
      if (!active) return;
      setFailure(error.message);
      setPhase(kept ? 'stale' : 'error');
    });
    return () => { active = false; moreRequest.current = null; };
  }, [listKey, retry, fetchPage, onSnapshot, field, idOf]);

  async function loadMore() {
    const list = latest.current;
    if (!list || list.key !== listKey || moreRequest.current || phase === 'refreshing') return;
    const token = {};
    moreRequest.current = token;
    setMore({ state: 'loading', error: '' });
    try {
      const next = await fetchPage(list.page + 1);
      if (moreRequest.current !== token) return;
      const items = new Map(list.items.map(item => [idOf(item), item]));
      for (const item of next[field]) if (!items.has(idOf(item))) items.set(idOf(item), item);
      onSnapshot({ ...list, items: [...items.values()], page: next.page, total: next.total, hasMore: next.hasMore, head: next.customer });
      setMore({ state: 'idle', error: '' });
    } catch (error) {
      if (moreRequest.current === token) setMore({ state: 'error', error: error.message });
    } finally {
      if (moreRequest.current === token) moreRequest.current = null;
    }
  }

  return {
    list: snapshot?.key === listKey ? snapshot : null, phase, failure, more, loadMore,
    reload
  };
}

function Loading({ id, text }) {
  return <View testID={id} style={s.loading} accessibilityLiveRegion="polite">
    <Text style={s.muted}>{text}</Text>
    <View style={s.line} /><View style={[s.line, { width: '58%' }]} />
    <View style={s.line} /><View style={[s.line, { width: '46%' }]} />
  </View>;
}

function Failure({ id, message, action, onRetry }) {
  return <View testID={id} style={s.panel}>
    <Text accessibilityLiveRegion="polite" style={s.error}>{message}</Text>
    <Pressable accessibilityRole="button" style={s.retry} onPress={onRetry}><Text style={s.link}>{action}</Text></Pressable>
  </View>;
}

function PagedStates({ id, paged, loadingText, children }) {
  const { list, phase, failure, more, loadMore, reload } = paged;
  if (!list) return phase === 'error'
    ? <Failure id={id + '-error'} message={failure} action="다시 불러오기" onRetry={reload} />
    : <Loading id={id + '-loading'} text={loadingText} />;
  return <>
    {phase === 'stale' && <Failure message={'최신 상태를 확인하지 못했어요. ' + failure} action="다시 확인" onRetry={reload} />}
    {children(list)}
    {more.state === 'error' && <Text accessibilityLiveRegion="polite" style={s.error}>{more.error}</Text>}
    {list.hasMore && <Pressable testID={id + '-more'} accessibilityRole="button"
      accessibilityState={{ busy: more.state === 'loading', disabled: phase === 'refreshing' }}
      disabled={more.state === 'loading' || phase === 'refreshing'} onPress={loadMore}
      style={({ pressed }) => [s.more, pressed && s.pressed]}>
      {more.state === 'loading' && <ActivityIndicator size="small" color="#4A5560" />}
      <Text style={s.moreText}>{more.state === 'loading' ? '불러오는 중' : more.state === 'error' ? '다시 시도' : '더 보기'}</Text>
    </Pressable>}
  </>;
}

const customerId = customer => customer.id;
const activityId = entry => entry.key;

export default function CustomerList({ query, onQuery, snapshot, onSnapshot, loadPage, onCustomer }) {
  const { text, filter } = query;
  const [term, setTerm] = useState(() => text.trim());
  useEffect(() => {
    const next = text.trim();
    if (next === term) return;
    const timer = setTimeout(() => setTerm(next), 300);
    return () => clearTimeout(timer);
  }, [text, term]);
  const fetchPage = useCallback(page => {
    const params = ['page=' + page, 'limit=' + pageSize];
    if (term) params.push('q=' + encodeURIComponent(term));
    if (filter === 'failed') params.push('status=failed');
    return loadPage(params.join('&'));
  }, [term, filter, loadPage]);
  const paged = usePagedList({ listKey: filter + '|' + term, fetchPage, snapshot, onSnapshot, field: 'customers', idOf: customerId });
  const phoneSearch = /^\d{4}$/.test(term);

  return <>
    <View style={s.search}>
      <TextInput testID="customer-search" accessibilityLabel="고객 이름 또는 번호 끝 4자리 검색"
        placeholder="이름 또는 번호 끝 4자리" placeholderTextColor="#5d6b61" value={text} maxLength={40}
        autoCorrect={false} returnKeyType="search" style={s.input}
        onChangeText={value => onQuery({ text: value, filter })}
        onSubmitEditing={() => setTerm(text.trim())} />
      {text.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="검색어 지우기" style={s.clear}
        onPress={() => { onQuery({ text: '', filter }); setTerm(''); }}><Text style={s.muted}>지우기</Text></Pressable>}
    </View>
    <View accessibilityRole="tablist" style={s.segment}>
      {filters.map(([id, label]) => <Pressable key={id} testID={'customer-filter-' + id} accessibilityRole="tab"
        accessibilityState={{ selected: filter === id }} style={[s.segmentItem, filter === id && s.segmentOn]}
        onPress={() => onQuery({ text, filter: id })}>
        <Text style={[s.segmentText, filter === id && s.segmentTextOn]}>{label}</Text>
      </Pressable>)}
    </View>
    <PagedStates id="customers" paged={paged} loadingText="손님 목록을 불러오고 있어요">{list => <>
      <View style={s.bar}>
        <Text testID="customers-summary" style={s.muted}>{(filter === 'failed' ? '발송 실패 손님 ' : '손님 ') + list.total + '명' +
          (term ? (phoneSearch ? ' · 번호 끝 ' + term : ' · ‘' + term + '’ 검색') : '')}</Text>
        {paged.phase === 'refreshing' && <Text accessibilityLiveRegion="polite" style={s.muted}>최신 상태 확인 중</Text>}
      </View>
      {list.items.length === 0 ? <Text testID="customers-empty" style={s.empty}>{emptyText(term, filter)}</Text> :
        list.items.map(customer => <Pressable key={customer.id} testID={'customer-' + customer.id} accessibilityRole="button"
          accessibilityLabel={(customer.name || unnamed) + ', 번호 끝 ' + customer.phoneLast4 + ', 매출 기록 ' + customer.saleCount + '건, 카드 ' + customer.cardCount + '건'}
          style={({ pressed }) => [s.row, pressed && s.pressed]} onPress={() => onCustomer(customer)}>
          <View style={s.body}>
            <Text style={[s.name, !customer.name && s.unnamed]}>{customer.name || unnamed}</Text>
            <Text style={s.muted}>끝자리 {customer.phoneLast4} · 최근 {day(customer.latestAt)}</Text>
          </View>
          <View style={s.side}>
            <Text style={s.count}>매출 {customer.saleCount}건 · 카드 {customer.cardCount}건 ›</Text>
            {customer.failedCount > 0 && <Text style={s.failed}>실패 {customer.failedCount}</Text>}
          </View>
        </Pressable>)}
    </>}</PagedStates>
  </>;
}

function ActivityRow({ entry, labels, onCard, onInquiry, busy }) {
  const time = seoul(entry.at).slice(11, 16);
  if (entry.kind === 'sale') {
    const cancelled = entry.cancelledAt !== null;
    return <View testID={'activity-' + entry.key} style={s.row}>
      <View style={s.body}>
        <Text style={s.category}>방문·매출</Text>
        <Text style={s.name}>{entry.service}</Text>
        <Text style={s.muted}>{paymentLabels[entry.method]} · {time}</Text>
      </View>
      <View style={s.side}>
        <Text style={[s.amount, cancelled && s.cancelled]}>{entry.amount.toLocaleString('ko-KR')}원</Text>
        {cancelled && <Text style={s.muted}>취소됨</Text>}
      </View>
    </View>;
  }
  const { card, kind } = entry;
  const status = kind === 'inquiry' && entry.question
    ? { text: card.inquiryStatus === 'answered' ? '답변 완료' : '답변할 문의' }
    : statusOf(card, labels);
  const title = kind === 'card' ? '펌 손질 안내' : '손님이 보낸 문의';
  const body = <>
    <View style={s.body}>
      <Text style={s.category}>{kind === 'card' ? '손질 카드' : '문의'}</Text>
      <Text style={s.name}>{title}</Text>
      {entry.question && <Text style={s.muted} numberOfLines={2}>{entry.question}</Text>}
      <Text style={s.muted}>{time}</Text>
    </View>
    <Text style={status.failed ? s.failed : s.status}>{status.text}{kind === 'card' || entry.question ? ' ›' : ''}</Text>
  </>;
  if (kind === 'inquiry' && !entry.question) return <View testID={'activity-' + entry.key} style={s.row}>{body}</View>;
  return <Pressable testID={'activity-' + entry.key} accessibilityRole="button" disabled={busy}
    style={({ pressed }) => [s.row, pressed && s.pressed]} onPress={() => kind === 'card' ? onCard(card) : onInquiry(card.id)}>
    {body}
  </Pressable>;
}

export function CustomerHistory({ customer, type, onType, snapshot, onSnapshot, loadPage, onCard, onInquiry, busy, labels }) {
  const fetchPage = useCallback(page => loadPage(customer.id, 'page=' + page + '&limit=' + pageSize + '&type=' + type), [customer.id, type, loadPage]);
  const paged = usePagedList({ listKey: customer.id + ':' + type, fetchPage, snapshot, onSnapshot, field: 'entries', idOf: activityId });
  const head = paged.list?.head || customer;
  const { reload } = paged;
  useEffect(() => {
    const focus = AppState.addEventListener('change', state => { if (state === 'active') reload(); });
    return () => focus.remove();
  }, [reload]);

  return <>
    <View style={s.profile}>
      <Text accessibilityRole="header" testID="customer-name" style={[s.profileName, !head.name && s.unnamed]}>{head.name || unnamed}</Text>
      <Text style={s.muted}>끝자리 {head.phoneLast4} · 매출 기록 {head.saleCount}건 · 손질 카드 {head.cardCount}건</Text>
    </View>
    <View accessibilityRole="tablist" style={s.segment}>
      {activityFilters.map(([id, label]) => <Pressable key={id} testID={'activity-filter-' + id} accessibilityRole="tab" disabled={busy}
        accessibilityState={{ selected: type === id }} style={[s.segmentItem, type === id && s.segmentOn]} onPress={() => onType(id)}>
        <Text style={[s.segmentText, type === id && s.segmentTextOn]}>{label}</Text>
      </Pressable>)}
    </View>
    <View style={s.bar}>
      <Text accessibilityRole="header" style={s.sectionTitle}>최근순</Text>
      <Pressable accessibilityRole="button" disabled={busy || paged.phase === 'refreshing' || paged.phase === 'loading'} style={s.retry} onPress={reload}>
        <Text style={s.link}>{paged.phase === 'refreshing' ? '갱신 중' : '새로고침'}</Text>
      </Pressable>
    </View>
    <PagedStates id="history" paged={paged} loadingText="고객 이력을 불러오고 있어요">{list =>
      list.items.length === 0 ? <Text testID="history-empty" style={s.empty}>
        {type === 'sales' ? '방문·매출 기록이 없어요.' : type === 'cards' ? '손질 카드나 문의 기록이 없어요.' : '이 고객의 기록이 아직 없어요.'}
      </Text> :
        list.items.map((entry, index) => {
          const date = seoul(entry.at).slice(0, 10);
          const previousDate = index > 0 && seoul(list.items[index - 1].at).slice(0, 10);
          return <React.Fragment key={entry.key}>
            {previousDate !== date && <Text accessibilityRole="header" style={s.date}>{historyDate(date)}</Text>}
            <ActivityRow entry={entry} onCard={onCard} onInquiry={onInquiry} busy={busy} labels={labels} />
          </React.Fragment>;
        })}</PagedStates>
  </>;
}

const s = StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#a6b6aa', borderRadius: 9, backgroundColor: '#fff' },
  input: { flex: 1, minHeight: 46, padding: 11, fontSize: 16, color: '#1d2b23' },
  clear: { minWidth: 56, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  segment: { flexDirection: 'row', padding: 4, gap: 4, borderRadius: 13, backgroundColor: '#EDEFF0' },
  segmentItem: { flex: 1, minHeight: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  segmentOn: { backgroundColor: '#1F2A33' },
  segmentText: { color: '#1F2A33', fontSize: 15, fontWeight: '600' },
  segmentTextOn: { color: '#fff', fontWeight: '700' },
  bar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 20 },
  sectionTitle: { color: '#1F2A33', fontSize: 17, fontWeight: '700' },
  profile: { padding: 16, gap: 4, borderRadius: 16, backgroundColor: '#fff' },
  profileName: { color: '#1F2A33', fontSize: 24, lineHeight: 31, fontWeight: '800', letterSpacing: -0.6 },
  loading: { backgroundColor: '#fff', padding: 16, borderRadius: 16, gap: 10 },
  line: { width: '82%', height: 13, backgroundColor: '#E3E7E9', borderRadius: 5 },
  panel: { backgroundColor: '#fff', borderRadius: 13, padding: 14, gap: 4 },
  retry: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  empty: { padding: 14, borderRadius: 13, backgroundColor: '#fff', color: '#4A5560', fontSize: 14, lineHeight: 20 },
  row: { minHeight: 60, padding: 12, gap: 8, flexDirection: 'row', alignItems: 'center',
    borderWidth: 1, borderColor: '#DDE2E4', borderRadius: 13, backgroundColor: '#fff' },
  pressed: { opacity: 0.8 },
  body: { flex: 1, gap: 2, minWidth: 0 },
  side: { alignItems: 'flex-end', gap: 2 },
  date: { color: '#48565E', fontWeight: '700', fontSize: 14, marginTop: 3 },
  category: { color: '#305D48', fontSize: 13, fontWeight: '700' },
  amount: { color: '#1F2A33', fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'] },
  cancelled: { color: '#4A5560', textDecorationLine: 'line-through' },
  name: { fontSize: 16, fontWeight: '600', color: '#1F2A33' },
  unnamed: { color: '#4A5560', fontStyle: 'italic' },
  count: { color: '#305D48', fontSize: 14, fontWeight: '700' },
  muted: { color: '#4A5560', fontSize: 14 },
  status: { color: '#305D48', fontSize: 14, fontWeight: '600' },
  failed: { color: '#A3352A', fontSize: 14, fontWeight: '700' },
  error: { color: '#A3352A', fontSize: 14, lineHeight: 20 },
  link: { color: '#305D48', fontWeight: '700' },
  more: { flexDirection: 'row', gap: 8, minHeight: 54, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: '#EDEFF0' },
  moreText: { color: '#1F2A33', fontSize: 15, fontWeight: '700' }
});
