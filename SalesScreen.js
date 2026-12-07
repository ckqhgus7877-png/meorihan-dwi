import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { cardSurface, colors, fieldChrome, pressFeedback } from './theme';

const methods = { card: '카드', cash: '현금', transfer: '계좌이체' };
const periods = { today: '오늘', week: '이번 주', month: '이번 달' };
const amountPattern = /^(?:[0-9]{1,9}|[0-9]{1,3}(?:,[0-9]{3}){1,2})$/;
const mobileNumber = /^010[0-9]{8}$/;
const amountLabel = amount => amount.toLocaleString('ko-KR') + '원';
const displayPhone = phone => phone.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3');
const customerName = customer => customer.name || '이름 미등록';
const timeLabel = timestamp => new Date(timestamp + 9 * 3600000).toISOString().slice(11, 16);
const dateLabel = timestamp => new Date(timestamp + 9 * 3600000).toISOString().slice(5, 10).replace('-', '/');
const dateRange = summary => summary.firstDate === summary.lastDate ? summary.firstDate : summary.firstDate + ' ~ ' + summary.lastDate;

function CustomerPicker({ choice, onChoice, request, locked, Button, Notice, desktop }) {
  const [query, setQuery] = useState('');
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState(null);
  const term = query.trim();

  useEffect(() => {
    if (choice) return;
    let active = true;
    setResult(null);
    const timer = setTimeout(() => {
      request('/api/sales/customers?q=' + encodeURIComponent(term))
        .then(data => { if (active) setResult({ term, customers: data.customers }); })
        .catch(error => { if (active) setResult({ term, error: error.message }); });
    }, term ? 240 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [term, choice, request, retry]);

  const matches = result?.term === term ? result : null;
  return <View style={s.panel}>
    <Text accessibilityRole="header" style={[s.section, desktop && s.counterTitle]}>{desktop ? '고객 찾기' : '고객'}</Text>
    {choice?.id ? <>
      <Text style={s.strong}>{customerName(choice)}</Text>
      <Text style={s.muted}>{displayPhone(choice.phone)}</Text>
    </> : choice ? <>
      <Text style={s.muted}>매출 기록과 함께 신규 고객으로 등록돼요.</Text>
      <Text style={s.label}>고객 이름</Text>
      <TextInput testID="sale-new-name" accessibilityLabel="고객 이름" value={choice.name} maxLength={40}
        editable={!locked} style={s.input} onChangeText={name => onChoice({ ...choice, name })} />
      <Text style={s.label}>고객 휴대폰 번호</Text>
      <TextInput testID="sale-new-phone" accessibilityLabel="고객 휴대폰 번호" value={choice.phone} maxLength={16}
        editable={!locked} keyboardType="phone-pad" style={s.input} onChangeText={phone => onChoice({ ...choice, phone })} />
    </> : <>
      <TextInput testID="sale-customer-search" accessibilityLabel="고객 검색" placeholder="이름 또는 번호 끝 4자리"
        placeholderTextColor={colors.muted} autoCorrect={false} maxLength={40} value={query} onChangeText={setQuery}
        editable={!locked} autoFocus={desktop} style={s.input} />
      <Button secondary title="신규 고객 등록" id="sale-new-customer" disabled={locked}
        onPress={() => onChoice({ name: '', phone: '' })} />
      {!matches ? <ActivityIndicator color={colors.primary} accessibilityLabel="고객을 불러오는 중" /> : matches.error ? <>
        <Notice error>{matches.error}</Notice>
        <Button title="검색 다시 시도" secondary onPress={() => setRetry(previous => previous + 1)} />
      </> : matches.customers.length ? <ScrollView style={desktop && s.counterResults} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {matches.customers.map(customer =>
        <Pressable key={customer.id} testID={'sale-customer-' + customer.id} accessibilityRole="button" disabled={locked}
          style={pressFeedback(s.option)} onPress={() => onChoice(customer)}>
          <Text style={s.strong}>{customerName(customer)}</Text>
          <Text style={s.muted}>{displayPhone(customer.phone)}</Text>
        </Pressable>)}
      </ScrollView> : <Text style={s.muted}>{term ? '검색어와 일치하는 고객이 없어요.' : '등록된 고객이 없어요.'}</Text>}
    </>}
    {choice && <Button secondary title="고객 다시 선택" id="sale-change-customer" disabled={locked} onPress={() => onChoice(null)} />}
  </View>;
}

function SaleForm({ sale, busy, request, onSave, onBack, Button, Notice, desktop, todayPanel }) {
  const [choice, setChoice] = useState(() => sale && { id: sale.customerId, name: sale.name, phone: sale.phone });
  const [service, setService] = useState(sale?.service || '');
  const [amount, setAmount] = useState(sale ? String(sale.amount) : '');
  const [method, setMethod] = useState(sale?.method || '');
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const pending = useRef(null);
  const digits = amount.replace(/,/g, '').trim();
  const validAmount = amountPattern.test(amount.trim()) && Number(digits) > 0;
  const phone = choice?.phone.replace(/[\s-]/g, '');
  const validCustomer = choice && (choice.id || (choice.name.trim() && mobileNumber.test(phone)));
  const ready = validCustomer && service.trim() && validAmount && method;
  const locked = busy || uncertain;

  async function submit() {
    if (busy || (!pending.current && !ready)) return;
    const customer = choice.id ? { customerId: choice.id } : { customer: { name: choice.name.trim(), phone } };
    if (!pending.current) {
      const operation = sale ? { version: sale.version } : {
        requestKey: globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
      };
      pending.current = { ...operation, ...customer, service: service.trim(), amount: Number(digits), method };
    }
    setError('');
    try {
      await onSave(sale ? '/api/sales/' + sale.id + '/edit' : '/api/sales', pending.current);
    } catch (failure) {
      const unknown = !failure.status || failure.status >= 500;
      setUncertain(unknown);
      setError(unknown ? '저장 결과를 확인하지 못했어요. 같은 기록을 다시 확인할 수 있어요.' : failure.message);
      if (!unknown) pending.current = null;
    }
  }

  const picker = <CustomerPicker choice={choice} onChoice={setChoice} request={request} locked={locked} Button={Button} Notice={Notice} desktop={desktop} />;
  const title = sale ? '매출 수정' : desktop ? '매출 입력' : '새 매출 기록';
  const fields = <>
    <View style={s.panel}>
      {desktop && <Text accessibilityRole="header" style={[s.section, s.counterTitle]}>{title}</Text>}
      <Text style={s.label}>시술명</Text>
      <TextInput testID="sale-service" accessibilityLabel="시술명" placeholder="예: 여성 커트" placeholderTextColor={colors.muted}
        editable={!locked} value={service} maxLength={80} style={s.input} onChangeText={setService} />
      <Text style={s.label}>받은 금액 (원)</Text>
      <TextInput testID="sale-amount" accessibilityLabel="받은 금액 (원)" keyboardType="number-pad" placeholder="0"
        placeholderTextColor={colors.muted} editable={!locked} value={amount} maxLength={16}
        style={[s.input, desktop && s.counterAmount]} onChangeText={setAmount} onSubmitEditing={submit} />
      {amount.length > 0 && !validAmount && <Notice error>1원 이상 999,999,999원 이하의 정수로 입력해 주세요.</Notice>}
      <Text style={s.label}>결제수단</Text>
      <View accessibilityRole="radiogroup" style={s.methods}>
        {Object.entries(methods).map(([id, label]) => <Pressable key={id} accessibilityRole="radio"
          accessibilityLabel={label} accessibilityState={{ checked: method === id, disabled: Boolean(locked) }}
          testID={'sale-method-' + id} disabled={locked} onPress={() => setMethod(id)} style={pressFeedback([s.method, method === id && s.checked])}>
          <Text style={[s.strong, method === id && s.checkedText]}>{label}</Text>
        </Pressable>)}
      </View>
      {desktop && <>
        <Notice error>{error}</Notice>
        <Button id="sale-save" disabled={busy || (!ready && !uncertain)} loading={busy}
          title={busy ? '저장 중' : uncertain ? '같은 기록 다시 확인' : sale ? '수정 저장' : '매출 기록'} onPress={submit} />
        {sale && <Button title="거래 내역으로" secondary disabled={busy} onPress={onBack} />}
      </>}
    </View>
    {!desktop && <>
      <Notice error>{error}</Notice>
      <Button id="sale-save" disabled={busy || (!ready && !uncertain)} loading={busy}
        title={busy ? '저장 중' : uncertain ? '같은 기록 다시 확인' : sale ? '수정 저장' : '매출 기록'} onPress={submit} />
      <Button title="오늘 매출로" secondary disabled={busy} onPress={onBack} />
    </>}
  </>;
  return desktop ? <View style={s.counterGrid}>
    <View style={s.counterColumn}>{picker}</View>
    <View style={s.counterEditor}>{fields}</View>
    <View style={s.counterColumn}>{todayPanel}</View>
  </View> : <>
    <Text accessibilityRole="header" style={s.pageTitle}>{title}</Text>
    {picker}
    {fields}
  </>;
}

function MethodTotals({ summary }) {
  return <View style={s.breakdown}>
    {Object.entries(methods).map(([id, label]) => <View key={id} style={s.methodLine}>
      <Text style={s.muted}>{label}</Text>
      <Text style={s.methodAmount}>{amountLabel(summary.byMethod[id])}</Text>
    </View>)}
  </View>;
}

export default function SalesScreen({ request, onBusyChange, Button, Notice, desktop = false }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');
  const [form, setForm] = useState(null);
  const [formVersion, setFormVersion] = useState(0);
  const [viewPeriod, setViewPeriod] = useState(null);
  const [confirmCancel, setConfirmCancel] = useState(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const refreshId = useRef(0);
  const requestedPeriod = useRef('today');

  useEffect(() => {
    refresh();
    const resume = AppState.addEventListener('change', state => { if (state === 'active' && !working.current) refresh(); });
    return () => { refreshId.current++; resume.remove(); };
  }, [request]);

  useEffect(() => {
    if (!report) return;
    const timer = setTimeout(() => refresh(), Math.max(100, report.nextRefreshAt - report.asOf));
    return () => clearTimeout(timer);
  }, [report]);

  useEffect(() => {
    if (desktop) return;
    setViewPeriod(null);
    if (requestedPeriod.current !== 'today') refresh('today');
  }, [desktop]);

  async function refresh(period = requestedPeriod.current) {
    requestedPeriod.current = period;
    const id = ++refreshId.current;
    setLoading(true);
    setLoadError('');
    try {
      const result = await request('/api/sales/dashboard?period=' + period);
      if (refreshId.current === id) setReport(result);
    } catch (failure) {
      if (refreshId.current === id) {
        setReport(null);
        setLoadError(failure.message);
      }
    } finally {
      if (refreshId.current === id) setLoading(false);
    }
  }

  async function write(path, payload, success) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    onBusyChange(true);
    setActionError('');
    Keyboard.dismiss();
    try {
      await request(path, payload);
      if (form || path === '/api/sales') {
        setForm(null);
        setFormVersion(value => value + 1);
      }
      setConfirmCancel(null);
      setMessage(success);
      await refresh();
    } finally {
      working.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  async function cancel(sale) {
    try {
      await write('/api/sales/' + sale.id + '/cancel', { version: sale.version }, '매출 기록을 취소했어요.');
    } catch (failure) {
      if (failure.status === 409) {
        setConfirmCancel(null);
        await refresh();
      }
      setActionError(failure.message);
    }
  }

  function edit(sale = null) {
    setActionError('');
    setMessage('');
    setConfirmCancel(null);
    setFormVersion(value => value + 1);
    setForm({ sale });
  }

  function openTransactions(period) {
    setActionError('');
    setMessage('');
    setConfirmCancel(null);
    setViewPeriod(period);
    refresh(period);
  }

  const summaries = !loading && report?.summaries;
  const today = summaries?.today;
  const selected = report?.period === (viewPeriod || 'today') && summaries?.[viewPeriod || 'today'];
  const transactions = selected ? report.transactions : [];
  const activity = <ActivityIndicator color={colors.primary} accessibilityLabel="매출을 불러오는 중" />;
  const loadFailure = loadError && <View style={s.loadFailure}>
    <Text accessibilityLiveRegion="polite" style={s.danger}>매출을 불러오지 못했어요.</Text>
    <Notice>{loadError}</Notice>
    <Button title="다시 불러오기" secondary disabled={busy} onPress={() => refresh()} />
  </View>;
  const notices = <>
    <Notice>{message}</Notice>
    <Notice error>{actionError}</Notice>
  </>;
  const refreshButton = <Pressable accessibilityRole="button" disabled={busy || loading} style={pressFeedback(s.linkButton)} onPress={() => refresh()}>
    <Text style={s.link}>새로고침</Text>
  </Pressable>;
  const transactionList = <>
    {selected && transactions.length === 0 && <Text style={s.muted}>이 기간에 기록한 매출이 없어요.</Text>}
    {transactions.map(sale => {
      const cancelled = sale.cancelledAt !== null;
      return <View key={sale.id} testID={'sale-row-' + sale.id} style={s.panel}>
        <View style={s.row}>
          <Text style={[s.strong, s.service]}>{sale.service}</Text>
          <Text style={cancelled ? s.cancelled : s.strong}>{amountLabel(sale.amount)}</Text>
        </View>
        <Text style={s.muted}>{customerName(sale)} · {sale.phone.slice(-4)} · {methods[sale.method]} · {viewPeriod && viewPeriod !== 'today' ? dateLabel(sale.createdAt) + ' ' : ''}{timeLabel(sale.createdAt)}</Text>
        {cancelled ? <Text style={s.muted}>취소됨</Text> : confirmCancel === sale.id ? <>
          <Text style={s.muted}>이 기록을 취소하면 오늘 합계에서 빠져요.</Text>
          <Button title="기록 취소 확인" secondary disabled={busy} onPress={() => cancel(sale)} />
          <Button title="돌아가기" secondary disabled={busy} onPress={() => setConfirmCancel(null)} />
        </> : <View style={s.actions}>
          <Pressable accessibilityRole="button" accessibilityLabel={sale.service + ' 기록 수정'} disabled={busy}
            style={pressFeedback(s.linkButton)} onPress={() => edit(sale)}><Text style={s.link}>수정</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={sale.service + ' 기록 취소'} disabled={busy}
            style={pressFeedback(s.linkButton)} onPress={() => { setConfirmCancel(sale.id); setActionError(''); setMessage(''); }}><Text style={s.danger}>기록 취소</Text></Pressable>
        </View>}
      </View>;
    })}
  </>;

  const todayPanel = <View style={s.panel}>
    <View style={s.row}>
      <Text accessibilityRole="header" style={[s.section, s.counterTitle]}>오늘 매출</Text>
      {refreshButton}
    </View>
    {loading ? activity : loadFailure}
    {today && <>
      <View style={s.todayAmounts}>
        <Text style={s.muted}>{today.firstDate} · {today.count}건</Text>
        <Text testID="sales-total" style={s.todayTotal} accessibilityLiveRegion="polite">{amountLabel(today.total)}</Text>
        <MethodTotals summary={today} />
      </View>
      {report.recentToday.length === 0 && <Text style={s.muted}>오늘 기록한 매출이 없어요.</Text>}
      {report.recentToday.map(sale => <View key={sale.id} style={s.previewRow}>
        <View style={s.service}>
          <Text style={s.strong} numberOfLines={1}>{sale.service}</Text>
          <Text style={s.muted}>{customerName(sale)} · {sale.cancelledAt !== null ? '취소됨' : methods[sale.method]}</Text>
        </View>
        <Text style={sale.cancelledAt !== null ? s.cancelled : s.strong}>{amountLabel(sale.amount)}</Text>
      </View>)}
      <Button title="오늘 거래 내역" secondary disabled={busy || Boolean(form)} onPress={() => openTransactions('today')} />
    </>}
  </View>;

  function editor() {
    return <SaleForm key={formVersion} sale={form?.sale} busy={busy} request={request} Button={Button} Notice={Notice}
      desktop={desktop} todayPanel={todayPanel}
      onSave={(path, body) => write(path, body, form?.sale ? '매출 기록을 수정했어요.' : '매출을 기록했어요.')}
      onBack={() => { setForm(null); setFormVersion(value => value + 1); refresh(); }} />;
  }

  if (desktop) {
    const showingTransactions = viewPeriod && !form;
    return <>
      {notices}
      <View style={[s.dashboardContent, showingTransactions && s.hidden]}>
        {editor()}
        <View style={s.analysis}>
          <Text accessibilityRole="header" style={[s.section, s.counterTitle]}>매출 분석</Text>
          {loading ? activity : !summaries ? <Text style={s.muted}>매출을 다시 불러오면 기간별 합계를 볼 수 있어요.</Text> :
            <View style={s.analysisGrid}>{Object.entries(periods).map(([period, label]) => {
              const summary = summaries[period];
              return <View key={period} testID={'sales-summary-' + period} style={[s.panel, s.analysisCard]}>
                <View style={s.row}>
                  <Text accessibilityRole="header" style={s.section}>{label}</Text>
                  <Text style={s.muted}>{summary.count}건</Text>
                </View>
                <Text style={s.analysisTotal}>{amountLabel(summary.total)}</Text>
                <Text style={s.muted}>{dateRange(summary)}</Text>
                <MethodTotals summary={summary} />
                <Pressable accessibilityRole="button" accessibilityLabel={label + ' 매출 내역 열기'}
                  testID={'sales-period-' + period} disabled={busy || Boolean(form)} style={pressFeedback(s.detailLink)} onPress={() => openTransactions(period)}>
                  <Text style={s.link}>거래 내역 보기 ›</Text>
                </Pressable>
              </View>;
            })}</View>}
        </View>
      </View>
      {showingTransactions && <View style={s.transactions}>
        <View style={s.row}>
          <Text accessibilityRole="header" style={s.pageTitle}>{periods[viewPeriod]} 거래 내역</Text>
          <Button title="대시보드로 돌아가기" secondary disabled={busy} onPress={() => { setViewPeriod(null); setConfirmCancel(null); }} />
        </View>
        {loading ? activity : loadFailure}
        {selected && <View style={s.todayAmounts}>
          <View style={s.row}>
            <Text style={s.muted}>{dateRange(selected)} · {selected.count}건</Text>
            <Text testID="sales-period-total" style={s.todayTotal}>{amountLabel(selected.total)}</Text>
          </View>
          <MethodTotals summary={selected} />
        </View>}
        {transactionList}
      </View>}
    </>;
  }

  if (form) return editor();
  return <>
    <View style={s.totalPanel}>
      <Text style={s.totalLabel}>{today ? today.firstDate + ' · 오늘 합계' : '오늘 합계'}</Text>
      {loading ? <ActivityIndicator color={colors.primary} accessibilityLabel="오늘 매출을 불러오는 중" /> :
        <Text testID="sales-total" style={s.total} accessibilityLiveRegion="polite">{today ? amountLabel(today.total) : '—'}</Text>}
    </View>
    <Button title="새 매출 기록" id="sale-start" disabled={busy} onPress={() => edit()} />
    {notices}
    {loadFailure}
    <View style={s.row}>
      <Text accessibilityRole="header" style={s.section}>오늘 기록</Text>
      {refreshButton}
    </View>
    {transactionList}
  </>;
}

const s = StyleSheet.create({
  hidden: { display: 'none' },
  dashboardContent: { gap: 16 },
  counterGrid: { flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
  counterColumn: { flex: 1, minWidth: 0 },
  counterEditor: { flex: 1.22, minWidth: 0 },
  counterTitle: { fontSize: 20, lineHeight: 28 },
  counterResults: { maxHeight: 168 },
  counterAmount: { color: colors.ink, fontSize: 25, fontWeight: '800', fontVariant: ['tabular-nums'] },
  todayAmounts: { ...cardSurface, backgroundColor: colors.tint, borderColor: colors.highlightBorder, padding: 14, gap: 6 },
  todayTotal: { color: colors.primaryPressed, fontSize: 30, lineHeight: 36, fontWeight: '800', fontVariant: ['tabular-nums'] },
  breakdown: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 4 },
  methodLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 4 },
  methodAmount: { color: colors.ink, fontWeight: '700', fontSize: 14, fontVariant: ['tabular-nums'] },
  previewRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: colors.line },
  analysis: { gap: 8 },
  analysisGrid: { flexDirection: 'row', gap: 16 },
  analysisCard: { flex: 1, minWidth: 0, gap: 6 },
  analysisTotal: { color: colors.ink, fontSize: 24, fontWeight: '800', fontVariant: ['tabular-nums'] },
  detailLink: { borderRadius: 8, minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  transactions: { width: '100%', maxWidth: 960, alignSelf: 'center', gap: 12 },
  loadFailure: { ...cardSurface, backgroundColor: '#FFF5F3', borderColor: '#FECACA', padding: 12, gap: 8 },
  totalPanel: { ...cardSurface, backgroundColor: colors.tint, borderColor: colors.highlightBorder, padding: 18, gap: 8, alignItems: 'flex-start' },
  totalLabel: { color: colors.muted, fontSize: 14, fontWeight: '600' },
  total: { color: colors.primaryPressed, fontSize: 30, fontWeight: '800', fontVariant: ['tabular-nums'] },
  pageTitle: { fontSize: 24, color: colors.ink, fontWeight: '800' },
  panel: { ...cardSurface, padding: 16, gap: 8 },
  section: { color: colors.ink, fontWeight: '700', fontSize: 17 },
  strong: { color: colors.ink, fontSize: 15, fontWeight: '700' },
  service: { flex: 1 },
  label: { color: colors.muted, fontSize: 14, fontWeight: '600' },
  muted: { color: colors.muted, fontSize: 14 },
  input: { ...fieldChrome, minHeight: 46, padding: 10, fontSize: 16 },
  option: { minHeight: 48, justifyContent: 'center', gap: 3, paddingVertical: 8, borderBottomWidth: 1, borderColor: colors.line },
  methods: { flexDirection: 'row', gap: 6 },
  method: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', padding: 6, borderWidth: 1, borderColor: colors.line, borderRadius: 10, backgroundColor: colors.white },
  checked: { backgroundColor: colors.tint, borderColor: colors.primary },
  checkedText: { color: colors.primaryPressed },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12 },
  linkButton: { borderRadius: 8, minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  link: { color: colors.primaryPressed, fontWeight: '700' },
  danger: { color: '#9B3028', fontWeight: '700' },
  cancelled: { color: colors.muted, textDecorationLine: 'line-through' }
});
