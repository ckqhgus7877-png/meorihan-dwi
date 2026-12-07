import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Animated, AppState, Easing, Image, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform,
  Pressable, ScrollView, Share, StyleSheet, Text, TextInput, useWindowDimensions, View
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as SecureStore from 'expo-secure-store';
import CustomerCalendar, { seoulDay } from './CustomerCalendar';
import CustomerList, { CustomerHistory, unnamed } from './AllCards';
import SalesScreen from './SalesScreen';
import { cardSurface, colors, fieldChrome, installWebTheme, pressFeedback } from './theme';

const apiRoot = (process.env.EXPO_PUBLIC_API_URL || (Platform.OS === 'android'
  ? 'http://10.0.2.2:8787'
  : 'http://127.0.0.1:8787')).replace(/\/$/, '');
const phonePattern = /^010[0-9]{8}$/;
const accessKeyName = 'mhd-designer-access';
const sections = { home: '대시보드', sales: '오늘 매출', calendar: '고객 캘린더', customers: '고객 관리', inbox: '문의함', installation: '단말기 설치 안내', settings: '설정' };
const cardOrigins = { calendar: '캘린더로', customer: '고객 이력으로' };

const deliveryLabels = {
  accepted: '발송 요청 완료',
  test_queued: '테스트 문자함에 저장됨',
  sending: '전송 중',
  checking: '전송 확인 중',
  failed: '전송 실패',
  expired: '링크 만료',
  revoked: '링크 차단됨'
};

function formattedPhone(digits) {
  return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7)].filter(Boolean).join('-');
}

async function readAccessKey() {
  return Platform.OS === 'web'
    ? globalThis.sessionStorage?.getItem(accessKeyName)
    : SecureStore.getItemAsync(accessKeyName);
}

async function persistAccessKey(value) {
  if (Platform.OS === 'web') {
    if (value) globalThis.sessionStorage?.setItem(accessKeyName, value);
    else globalThis.sessionStorage?.removeItem(accessKeyName);
  } else if (value) await SecureStore.setItemAsync(accessKeyName, value);
  else await SecureStore.deleteItemAsync(accessKeyName);
}

async function request(path, key, body) {
  let response;
  try {
    response = await fetch(apiRoot + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + key, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(20000) : undefined
    });
  } catch {
    throw new Error('서버에 연결하지 못했어요. 연결 상태를 확인해 주세요.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || '처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function Button({ title, onPress, secondary, hero, disabled, loading, id, label }) {
  return <Pressable
    testID={id}
    accessibilityRole="button"
    accessibilityLabel={label || title}
    disabled={disabled}
    accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(loading) }}
    onPress={onPress}
    style={({ pressed }) => [styles.button, secondary && styles.secondaryButton, hero && styles.heroButton,
      disabled && styles.disabledButton, pressed && !disabled && (secondary ? styles.pressedSecondary : styles.pressedButton)]}
  >{loading && <ActivityIndicator size="small" color={secondary || disabled ? colors.primary : colors.white} />}<Text style={[styles.buttonText, secondary && styles.secondaryText, disabled && styles.disabledText]}>{title}</Text></Pressable>;
}

function Notice({ children, error = false }) {
  if (!children) return null;
  return <Text accessibilityLiveRegion="polite" style={[styles.notice, error && styles.error]}>{children}</Text>;
}

function InstallationGuide() {
  const [linkFailed, setLinkFailed] = useState(false);
  let inquiryUrl;
  try {
    const url = new URL(process.env.EXPO_PUBLIC_INSTALL_INQUIRY_URL || '');
    if (url.protocol === 'https:' && !url.username && !url.password) inquiryUrl = url.href;
  } catch {
    // There is no install contact button until a support URL is configured.
  }
  return <>
    <View style={styles.settingsGroup}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>가입 조건</Text>
      <Text style={styles.muted}>매장 1곳, 카드 단말기 1대 기준</Text>
      <Text testID="install-monthly-price" style={styles.heading}>월 25,900원 (부가세 포함)</Text>
      <Text style={styles.bold}>카드 단말기 1대 포함 · 최초 설치비·출장비 별도</Text>
      <Text style={styles.muted}>월 구독료에는 머리한 뒤 이용료와 단말기 1대 사용료가 포함돼요.</Text>
      <Text style={styles.muted}>최초 설치비와 출장비는 매장 부담의 1회 비용이에요. 매장과 대리점 조건에 따른 견적을 먼저 확인해요.</Text>
    </View>
    <View style={styles.settingsGroup}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>단말기 설치 요청</Text>
      {inquiryUrl ? <>
        <Text style={styles.muted}>머리한 뒤 팀이 매장 정보를 확인하고 견적 및 일정을 조율해요.</Text>
        <Button title="설치 문의하기" onPress={() => {
          setLinkFailed(false);
          Linking.openURL(inquiryUrl).catch(() => setLinkFailed(true));
        }} />
        <Notice error>{linkFailed ? '문의 페이지를 열지 못했어요. 다시 시도해 주세요.' : ''}</Notice>
      </> : <Text testID="install-contact-unavailable" style={styles.muted}>온라인 접수 창구를 준비 중이에요. 머리한 뒤 팀과 이미 상담 중이라면 기존 상담 대화로 설치를 문의해 주세요.</Text>}
    </View>
    <View style={styles.settingsGroup}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>설치에서 첫 결제까지</Text>
      <Text style={styles.bold}>설치 조건 확인</Text>
      <Text style={styles.muted}>팀이 매장명, 설치 주소, 연락처, 기존 단말기 사용 여부를 확인해 협력 VAN 대리점에 전달해요.</Text>
      <Text style={styles.bold}>견적 확인과 방문 일정 조율</Text>
      <Text style={styles.muted}>원장님이 설치비·출장비 견적을 확인한 뒤 팀이 방문 일정을 조율해요. 필요한 카드 가맹 서류와 본인인증도 준비해 주세요.</Text>
      <Text style={styles.bold}>현장 설치와 테스트</Text>
      <Text style={styles.muted}>대리점에 단말기 설치, 카드 가맹 설정, 머리한 뒤 결제 기능 활성화와 현장 결제·취소 테스트를 요청해요.</Text>
    </View>
    <View style={styles.guideNote}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>연동 준비 매장의 설치 완료 기준</Text>
      <Text style={styles.bodyText}>카운터 PC에서 카드 결제 요청 → 단말기에 금액 표시 → 승인 후 머리한 뒤 매출에 반영 → 취소 후 합계 수정</Text>
    </View>
  </>;
}

function SettingsForm({ loadSettings, onSave, onSignOut, busy }) {
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    loadSettings().then(settings => {
      if (!active) return;
      setSaved(settings);
      setDraft(settings);
    }).catch(failure => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [loadSettings, reload]);

  function edit(field, value) {
    setDraft(previous => ({ ...previous, [field]: value }));
    setError('');
    setMessage('');
  }

  async function save() {
    setError('');
    setMessage('');
    try {
      const updated = await onSave({ guide: draft.guide, shopName: draft.shopName, shopPhone: draft.shopPhone });
      if (!updated) return;
      setSaved(updated);
      setDraft(updated);
      setMessage('설정을 저장했어요.');
    } catch (failure) {
      setError(failure.message);
    }
  }

  const changed = draft && ['guide', 'shopName', 'shopPhone'].some(field => draft[field] !== saved?.[field]);
  return <>
    {draft ? <>
      <View style={styles.settingsGroup}>
        <View style={styles.sectionHeader}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>기본 손질 안내</Text>
          <Pressable accessibilityRole="button" style={pressFeedback(styles.back)}
            disabled={busy || draft.guide === draft.defaultGuide} onPress={() => edit('guide', draft.defaultGuide)}>
            <Text style={styles.muted}>기본값 사용</Text>
          </Pressable>
        </View>
        <Text style={styles.muted}>새 펌 카드에 미리 채워져요. 카드마다 바꿀 수 있어요.</Text>
        <TextInput testID="settings-guide" accessibilityLabel="기본 손질 안내" value={draft.guide}
          onChangeText={value => edit('guide', value)} multiline maxLength={1200}
          editable={!busy} style={[styles.input, styles.multiline]} />
      </View>
      <View style={styles.settingsGroup}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>매장 정보</Text>
        <Text style={styles.muted}>손님이 여는 카드에 표시돼요. 이미 보낸 유효한 카드에도 적용돼요.</Text>
        <Text style={styles.label}>매장 이름 (선택)</Text>
        <TextInput testID="settings-shop-name" accessibilityLabel="매장 이름 (선택)" value={draft.shopName}
          onChangeText={value => edit('shopName', value)} editable={!busy} maxLength={40} style={styles.input} />
        <Text style={styles.label}>매장 연락처 (선택)</Text>
        <TextInput testID="settings-shop-phone" accessibilityLabel="매장 연락처 (선택)" value={draft.shopPhone}
          onChangeText={value => edit('shopPhone', value)} editable={!busy} keyboardType="phone-pad"
          maxLength={24} style={styles.input} />
      </View>
      <Button id="settings-save" title="설정 저장" disabled={busy || !changed || !draft.guide.trim()} onPress={save} />
      <Notice>{message}</Notice>
    </> : error ?
      <Button title="설정 다시 불러오기" secondary disabled={busy} onPress={() => { setError(''); setReload(value => value + 1); }} /> :
      <ActivityIndicator color={colors.primary} accessibilityLabel="설정 불러오는 중" />}
    <Notice error>{error}</Notice>
    <View style={styles.settingsGroup}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>계정</Text>
      <Button title="로그아웃" secondary id="settings-sign-out" disabled={busy}
        onPress={() => onSignOut().catch(failure => setError(failure.message))} />
    </View>
  </>;
}

function ThreadPhoto({ id, label, uri, onOpen }) {
  if (!uri) return <View style={styles.threadPhoto}><View style={[styles.threadImage, styles.placeholder, styles.absentPhoto]}><Text style={styles.muted}>사진 없음</Text></View><Text style={styles.muted}>{label}</Text></View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={label + ' 크게 보기'} style={pressFeedback(styles.threadPhoto)}
    onPress={() => onOpen({ uri, label })}>
    <Image testID={id} source={{ uri }} accessibilityLabel={label} style={styles.threadImage} resizeMode="cover" />
    <Text style={styles.muted}>{label}</Text>
  </Pressable>;
}

function InquiryThumb({ id, hasPhoto, accessKey }) {
  const [uri, setUri] = useState(null);
  useEffect(() => {
    if (!hasPhoto) return;
    let active = true;
    request('/api/cards/' + id + '/inquiry-thumbnail', accessKey)
      .then(data => { if (active) setUri(data.thumbnail); }).catch(() => {});
    return () => { active = false; };
  }, [id, hasPhoto, accessKey]);
  return uri ? <Image source={{ uri }} style={styles.inboxThumb} accessibilityLabel="문의 사진" /> :
    <View style={[styles.inboxThumb, styles.placeholder]}><Text style={styles.muted}>{hasPhoto ? '사진' : '사진 없음'}</Text></View>;
}

function InquiryLoading() {
  return <View style={styles.loadingPanel} accessibilityLiveRegion="polite">
    <Text style={styles.muted}>문의를 불러오고 있어요</Text>
    <View style={styles.loadingLine} /><View style={[styles.loadingLine, { width: '58%' }]} />
  </View>;
}

function NavigationDrawer({ screen, reducedMotion, onDismiss, wide }) {
  const { width } = useWindowDimensions();
  const drawerWidth = Math.min(320, Math.round(width * 0.8));
  const progress = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  const closing = useRef(false);
  useEffect(() => {
    if (closing.current) return;
    const opening = Animated.timing(progress, { toValue: 1, duration: reducedMotion ? 0 : 220,
      easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' });
    opening.start();
    return () => opening.stop();
  }, [progress, reducedMotion]);

  function close(destination) {
    if (closing.current) return;
    closing.current = true;
    Animated.timing(progress, { toValue: 0, duration: reducedMotion ? 0 : 170,
      easing: Easing.in(Easing.cubic), useNativeDriver: Platform.OS !== 'web' })
      .start(({ finished }) => { if (finished) onDismiss(destination); });
  }

  return <Modal visible transparent animationType="none" onRequestClose={() => close()}>
    <View style={styles.fill}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.menuShade, { opacity: progress }]}>
        <Pressable accessible={false} testID="menu-backdrop" style={styles.fill} onPress={() => close()} />
      </Animated.View>
      <View pointerEvents="box-none" style={[styles.menuFrame, wide && styles.counterWidth]}>
        <Animated.View testID="menu-drawer" style={[styles.menuPanel, { width: drawerWidth,
          transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-drawerWidth, 0] }) }] }]}>
          <SafeAreaView style={styles.fill}>
            <ScrollView contentContainerStyle={styles.menuContent} keyboardShouldPersistTaps="handled">
              <View style={styles.sectionHeader}><Text accessibilityRole="header" style={styles.sectionTitle}>메뉴</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="메뉴 닫기" style={pressFeedback(styles.menuButton)}
                  onPress={() => close()}><Text style={styles.muted}>닫기</Text></Pressable></View>
              {Object.entries(sections).map(([id, label]) => <Pressable key={id} accessibilityRole="button"
                accessibilityState={{ selected: id === screen }}
                style={pressFeedback([styles.row, id === 'settings' && styles.menuSettings, id === screen && styles.selected])}
                onPress={() => close(id)}><Text style={[styles.bold, id === screen && styles.selectedText]}>{label}</Text></Pressable>)}
            </ScrollView>
          </SafeAreaView>
        </Animated.View>
      </View>
    </View>
  </Modal>;
}

function AppContent() {
  const { width } = useWindowDimensions();
  useEffect(installWebTheme, []);
  const desktop = Platform.OS === 'web' && width >= 1024;
  const [screen, setScreen] = useState('starting');
  const [accessKey, setAccessKey] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [calendarDate, setCalendarDate] = useState(() => seoulDay());
  const [cardOrigin, setCardOrigin] = useState('home');
  const [inquiryOrigin, setInquiryOrigin] = useState('home');
  const [captureOrigin, setCaptureOrigin] = useState('home');
  const [installationOrigin, setInstallationOrigin] = useState('login');
  const [retaking, setRetaking] = useState(false);
  const loadMonth = useCallback(month => request('/api/calendar?month=' + month, accessKey), [accessKey]);
  const loadSettings = useCallback(() => request('/api/settings', accessKey), [accessKey]);
  const salesRequest = useCallback((path, body) => request(path, accessKey, body), [accessKey]);
  const [customerQuery, setCustomerQuery] = useState({ text: '', filter: 'all' });
  const [customerList, setCustomerList] = useState(null);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [historyList, setHistoryList] = useState(null);
  const [historyType, setHistoryType] = useState('all');
  const loadCustomers = useCallback(params => request('/api/customer-management?' + params, accessKey), [accessKey]);
  const loadHistory = useCallback((id, params) => request('/api/customer-management/' + id + '/history?' + params, accessKey), [accessKey]);
  const [keyInput, setKeyInput] = useState('');
  const [dashboard, setDashboard] = useState(null);
  const [phone, setPhone] = useState('');
  const [customer, setCustomer] = useState('');
  const [guide, setGuide] = useState('');
  const [editGuide, setEditGuide] = useState(false);
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [currentCard, setCurrentCard] = useState(null);
  const [actionNote, setActionNote] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraFault, setCameraFault] = useState(false);
  const [checkingSend, setCheckingSend] = useState(false);
  const motion = useRef(new Animated.Value(1)).current;
  const [reducedMotion, setReducedMotion] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web' && typeof window.matchMedia === 'function') {
      const media = window.matchMedia('(prefers-reduced-motion: reduce)');
      const sync = () => setReducedMotion(media.matches);
      sync();
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setReducedMotion(value); });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReducedMotion);
    return () => { active = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    motion.setValue(reducedMotion ? 1 : 0);
    if (reducedMotion) return;
    const duration = screen === 'compose' ? 280 : screen === 'home' ? 180 : 220;
    const transition = Animated.timing(motion, { toValue: 1, duration, useNativeDriver: Platform.OS !== 'web' });
    transition.start();
    return () => transition.stop();
  }, [screen, reducedMotion, motion]);
  const [refreshDashboard, setRefreshDashboard] = useState(0);
  const [inquiryCard, setInquiryCard] = useState(null);
  const [openingInquiry, setOpeningInquiry] = useState(null);
  const [reply, setReply] = useState('');
  const [expandedPhoto, setExpandedPhoto] = useState(null);
  const camera = useRef(null);
  const working = useRef(false);
  const requestKey = useRef('');
  const pendingPayload = useRef(null);

  useEffect(() => {
    let cancelled = false;
    async function restore() {
      try {
        const key = await readAccessKey();
        if (!key) {
          if (!cancelled) setScreen('login');
          return;
        }
        const info = await request('/api/dashboard', key);
        if (cancelled) return;
        setAccessKey(key);
        setDashboard(info);
        setScreen('home');
      } catch (failure) {
        if (cancelled) return;
        setError(failure.message);
        setScreen('login');
      }
    }
    restore();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!['home', 'inbox'].includes(screen) || !accessKey) return;
    let active = true;
    let fetching = false;
    async function refresh() {
      if (fetching || working.current || ['background', 'inactive'].includes(AppState.currentState)) return;
      fetching = true;
      try {
        const info = await request('/api/dashboard', accessKey);
        if (active && !working.current) setDashboard(info);
      } catch {
        // Keep the last available list so a temporary interruption does not blank the home screen.
      } finally {
        fetching = false;
        if (active) setRefreshing(false);
      }
    }
    refresh();
    const timer = setInterval(refresh, 8000);
    const resume = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { active = false; clearInterval(timer); resume.remove(); };
  }, [screen, accessKey, refreshDashboard]);

  async function signIn() {
    if (working.current || !keyInput.trim()) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const key = keyInput.trim();
      const info = await request('/api/dashboard', key);
      await persistAccessKey(key);
      setAccessKey(key);
      setKeyInput('');
      setDashboard(info);
      Keyboard.dismiss();
      setScreen('home');
    } catch (failure) {
      setError(failure.message);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function saveSettings(body) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    Keyboard.dismiss();
    try {
      const settings = await request('/api/settings', accessKey, body);
      setDashboard(previous => ({ ...previous, guide: settings.guide }));
      return settings;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function signOut() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await persistAccessKey(null);
      setAccessKey('');
      setDashboard(null);
      setCustomerList(null);
      setSelectedCustomer(null);
      setHistoryList(null);
      setCustomerQuery({ text: '', filter: 'all' });
      setHistoryType('all');
      setCurrentCard(null);
      setInquiryCard(null);
      setExpandedPhoto(null);
      setPhoto(null);
      setPhone('');
      setCustomer('');
      setGuide('');
      setReply('');
      setKeyInput('');
      pendingPayload.current = null;
      setCheckingSend(false);
      navigate('login');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function launchCamera(fresh, recipient) {
    if (working.current) return;
    if (fresh) {
      setCaptureOrigin(recipient ? 'calendar' : 'home');
      pendingPayload.current = null;
      setCheckingSend(false);
      requestKey.current = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
      setPhoto(null);
      setPhone(recipient?.phone || '');
      setCustomer(recipient?.customer || '');
      setGuide(dashboard.guide);
      setEditGuide(false);
    }
    setRetaking(!fresh);
    setError('');
    setCameraFault(false);
    setCameraReady(false);
    setScreen('camera');
    if (!permission?.granted && permission?.canAskAgain !== false) {
      try { await requestPermission(); }
      catch { setError('카메라 권한을 열지 못했어요. 사진 없이 계속할 수 있어요.'); }
    }
  }

  async function takePhoto() {
    if (working.current || !cameraReady || !camera.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const captured = await camera.current.takePictureAsync({
        quality: 0.72, base64: true, exif: false, ...(Platform.OS === 'web' ? { imageType: 'jpg' } : {})
      });
      const data = (captured?.base64 || (Platform.OS === 'web' ? captured?.uri : '') || '')
        .replace(/^data:image\/(?:jpeg|jpg);base64,/, '');
      if (!data) throw new Error();
      setPhoto(data);
      setScreen('compose');
    } catch {
      setError('사진을 찍지 못했어요. 다시 찍거나 사진 없이 계속해 주세요.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function openCard(card, origin = 'home') {
    setCardOrigin(origin);
    setError('');
    setActionNote('');
    setConfirmRevoke(false);
    setCurrentCard(card);
    setScreen('result');
  }

  function rememberCard(card, origin) {
    setDashboard(previous => {
      const cards = [card, ...previous.cards.filter(item => item.id !== card.id)].slice(0, 5);
      const name = (card.customer || '').trim();
      const recent = card.status === 'revoked' ? previous.recent : [
        { phone: card.phone, name },
        ...previous.recent.filter(item => item.phone !== card.phone || (item.name || '') !== name)
      ].slice(0, 3);
      return { ...previous, cards, recent };
    });
    setHistoryList(previous => previous && { ...previous, items: previous.items.map(item => item.id === card.id ? { ...item, ...card } : item) });
    openCard({ ...currentCard, ...card, inquiryStatus: card.inquiryStatus ?? (card.id === currentCard?.id ? currentCard.inquiryStatus : null) }, origin);
  }

  async function sendCard() {
    if (working.current || (!pendingPayload.current && (!phonePattern.test(phone) || !guide.trim()))) return;
    working.current = true;
    setBusy(true);
    setError('');
    Keyboard.dismiss();
    pendingPayload.current ??= {
      requestKey: requestKey.current, phone, customer, guide: guide.trim(), photo
    };
    try {
      const card = await request('/api/cards', accessKey, pendingPayload.current);
      pendingPayload.current = null;
      setCheckingSend(false);
      setPhoto(null);
      rememberCard(card, captureOrigin);
    } catch (failure) {
      const knownRejection = [400, 401, 403, 413, 415].includes(failure.status);
      if (knownRejection) pendingPayload.current = null;
      setCheckingSend(!knownRejection);
      setError(knownRejection ? failure.message : '발송 결과를 확인하지 못했어요. 같은 카드의 상태를 다시 확인할 수 있어요.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function cardAction(action) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    setActionNote('');
    setRetrying(action === 'retry');
    try {
      const path = '/api/cards/' + currentCard.id + (action === 'refresh' ? '' : '/' + action);
      const card = await request(path, accessKey, action === 'refresh' ? undefined : {});
      rememberCard(card, cardOrigin);
    } catch (failure) {
      setError(failure.message);
    } finally {
      working.current = false;
      setBusy(false);
      setRetrying(false);
    }
  }

  async function shareCard() {
    try {
      if (Platform.OS === 'web') {
        await navigator.clipboard.writeText(currentCard.link);
        setActionNote('링크를 복사했어요.');
      } else await Share.share({ message: currentCard.link });
    } catch {
      setActionNote(currentCard.link);
    }
  }

  async function openInquiry(id) {
    if (working.current) return;
    working.current = true;
    setOpeningInquiry(id);
    setBusy(true);
    setError('');
    try {
      const detail = await request('/api/cards/' + id + '/inquiry', accessKey);
      setInquiryCard(detail);
      setInquiryOrigin(screen);
      setReply('');
      setScreen('inquiry');
    } catch (failure) {
      setError(failure.message);
    } finally {
      setOpeningInquiry(null);
      working.current = false;
      setBusy(false);
    }
  }

  async function sendReply() {
    if (working.current || !reply.trim() || inquiryCard?.inquiry.answer !== null) return;
    working.current = true;
    setBusy(true);
    setError('');
    Keyboard.dismiss();
    try {
      const detail = await request('/api/cards/' + inquiryCard.id + '/inquiry/answer', accessKey, { answer: reply.trim() });
      setInquiryCard(detail);
      setCurrentCard(previous => previous?.id === detail.id ? { ...previous, inquiryStatus: 'answered' } : previous);
      setDashboard(previous => ({
        ...previous,
        pending: (previous.pending || []).filter(item => item.id !== detail.id),
        cards: previous.cards.map(item => item.id === detail.id ? { ...item, inquiryStatus: 'answered' } : item)
      }));
      setReply('');
    } catch (failure) {
      setError(failure.message);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const isTest = dashboard?.mode === 'outbox';
  const counter = desktop && (screen === 'home' || screen === 'sales');
  const selected = phonePattern.test(phone);
  // A recent customer is picked only when both the full phone and the trimmed name match.
  const isPicked = recipient => recipient.phone === phone && (recipient.name || '') === customer.trim();
  const pending = dashboard?.pending || [];
  const currentInquiryStatus = currentCard?.inquiryStatus || dashboard?.cards.find(card => card.id === currentCard?.id)?.inquiryStatus;
  const inactiveCard = ['expired', 'revoked'].includes(currentCard?.status);
  const title = { customer: '고객 이력', result: '손님 카드', camera: '시술 사진', compose: '카드 보내기', inquiry: '손님 문의' }[screen] ||
    (screen === 'home' ? '머리한 뒤' : sections[screen]) || '머리한 뒤';
  const canGoBack = ['camera', 'compose', 'inquiry', 'result', 'customer', 'installation'].includes(screen);
  function navigate(destination) {
    setMenuOpen(false);
    setError('');
    setScreen(destination);
  }
  function openCustomerList() {
    setCustomerQuery({ text: '', filter: 'all' });
    navigate('customers');
  }
  function openInstallation() {
    setInstallationOrigin(screen);
    navigate('installation');
  }
  function openCustomer(customer) {
    setSelectedCustomer(customer);
    setHistoryType('all');
    setHistoryList(previous => previous?.key === customer.id + ':all' ? previous : null);
    navigate('customer');
  }
  function back() {
    setError('');
    if (screen === 'inquiry') setScreen(inquiryOrigin);
    else if (screen === 'installation') setScreen(installationOrigin);
    else if (screen === 'result') setScreen(cardOrigin);
    else if (screen === 'customer') setScreen('customers');
    else if (screen === 'camera' && retaking) setScreen('compose');
    else setScreen(captureOrigin);
  }

  return <SafeAreaView style={styles.safe}>
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.shell, counter && styles.counterWidth, desktop && ['customers', 'customer'].includes(screen) && styles.customerWidth]}>
        <View style={styles.header}>
          {canGoBack && <Pressable accessibilityRole="button" disabled={busy || checkingSend}
            style={pressFeedback(styles.back)} onPress={back}><Text style={styles.muted}>‹ 뒤로</Text></Pressable>}
          {sections[screen] && !canGoBack && <Pressable accessibilityRole="button" accessibilityLabel="메뉴 열기" disabled={busy}
            style={pressFeedback(styles.menuButton)} onPress={() => setMenuOpen(true)}>
            {[0, 1, 2].map(line => <View key={line} style={styles.menuLine} />)}
          </Pressable>}
          {!canGoBack && <Image source={require('./assets/brand-symbol.png')} style={{ width: 30, height: 30 }} accessible={false} />}
          <Text style={styles.brand}>{title}</Text>
          {counter && <Pressable accessibilityRole="button" accessibilityLabel="단말기 설치 안내"
            disabled={busy} style={pressFeedback(styles.counterCamera)} onPress={openInstallation}><Text style={styles.link}>단말기 설치 안내</Text></Pressable>}
          {counter && <Pressable accessibilityRole="button" accessibilityLabel="고객 관리"
            disabled={busy} style={pressFeedback(styles.counterCamera)} onPress={openCustomerList}><Text style={styles.link}>고객 관리</Text></Pressable>}
          {counter && <Pressable accessibilityRole="button" accessibilityLabel="사진 찍고 카드 보내기"
            disabled={busy} style={pressFeedback(styles.counterCamera)} onPress={() => launchCamera(true)}>
            <Text style={styles.link}>사진 찍고 카드 보내기</Text>
          </Pressable>}
          {isTest && <Text style={styles.mode}>테스트 모드</Text>}
          {!isTest && screen === 'home' && <Text style={styles.mode}>디자이너</Text>}
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" style={styles.fill} contentContainerStyle={styles.content}>
          <Animated.View style={{ gap: 14, opacity: motion, transform: [{ translateY: motion.interpolate({ inputRange: [0, 1], outputRange: [9, 0] }) }] }}>
          {screen === 'starting' && <InquiryLoading />}
          {screen === 'login' && <>
            <Text style={styles.heading}>디자이너 로그인</Text>
            <Text style={styles.label}>접속 키</Text>
            <TextInput testID="access-key" accessibilityLabel="접속 키" autoCapitalize="none" autoCorrect={false}
              secureTextEntry value={keyInput} onChangeText={setKeyInput} style={styles.input} />
            <Notice error>{error}</Notice>
            <Button title={busy ? '확인 중' : '로그인'} id="sign-in" disabled={busy || !keyInput.trim()} onPress={signIn} />
            <Button title="가입·설치 안내" id="open-installation" secondary disabled={busy} onPress={openInstallation} />
          </>}
          {screen === 'home' && !counter && <>
            <Button title="사진 찍고 카드 보내기" hero id="open-camera" onPress={() => launchCamera(true)} />
            <Button title="오늘 매출" secondary id="open-sales" onPress={() => navigate('sales')} />
          </>}
          {(screen === 'sales' || counter) && <SalesScreen request={salesRequest} onBusyChange={setBusy} Button={Button} Notice={Notice} desktop={counter} />}
          {((screen === 'home' && !counter) || screen === 'inbox') && <>
            <View style={styles.sectionHeader}>
              <View style={styles.countRow}><Text accessibilityRole="header" style={styles.sectionTitle}>답변할 문의</Text>{pending.length > 0 && <Text style={styles.countBadge}>{pending.length}건</Text>}</View>
              <Pressable testID="refresh-inquiries" accessibilityRole="button" style={pressFeedback(styles.back)}
                onPress={() => { setRefreshing(true); setRefreshDashboard(value => value + 1); }}>
                <Text style={styles.muted}>새로고침</Text>
              </Pressable>
            </View>
            {refreshing ? <InquiryLoading /> : pending.length === 0 ? <Text style={styles.emptyState}>답변할 문의가 없어요.</Text> :
              (screen === 'home' ? pending.slice(0, 2) : pending).map(item => <Pressable testID={'pending-' + item.id} key={item.id} accessibilityRole="button"
                disabled={busy} style={pressFeedback(styles.row)} onPress={() => openInquiry(item.id)}>
                <InquiryThumb id={item.id} hasPhoto={item.hasPhoto} accessKey={accessKey} />
                <View style={styles.rowBody}>
                  <Text style={styles.bold}>{item.customer || item.phone.slice(-4) + ' 손님'}</Text>
                  <Text style={styles.muted} numberOfLines={2}>{item.question}</Text>
                </View>
                {openingInquiry === item.id && <Text accessibilityLiveRegion="polite" style={styles.muted}>여는 중</Text>}
              </Pressable>)}
            <Notice error>{error}</Notice>
            {screen === 'home' && pending.length > 2 && <Button title="문의함 전체 보기" secondary onPress={() => navigate('inbox')} />}
          </>}
          {screen === 'calendar' && <CustomerCalendar date={calendarDate} onDate={setCalendarDate}
            loadMonth={loadMonth} labels={deliveryLabels} onCard={card => openCard(card, 'calendar')} />}
          {screen === 'settings' && <SettingsForm loadSettings={loadSettings} onSave={saveSettings} onSignOut={signOut} busy={busy} />}
          {screen === 'installation' && <InstallationGuide />}
          {screen === 'customers' && <CustomerList query={customerQuery} onQuery={setCustomerQuery} snapshot={customerList} onSnapshot={setCustomerList}
            loadPage={loadCustomers} onCustomer={openCustomer} />}
          {screen === 'customer' && selectedCustomer && <>
            <Notice error>{error}</Notice>
            <CustomerHistory customer={selectedCustomer} type={historyType} onType={setHistoryType}
              snapshot={historyList} onSnapshot={setHistoryList} loadPage={loadHistory} labels={deliveryLabels}
              busy={busy} onCard={card => openCard(card, 'customer')} onInquiry={openInquiry} />
          </>}
          {screen === 'home' && !counter && <>
            <View style={styles.sectionHeader}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>최근 카드</Text>
              <Pressable testID="open-all-cards" accessibilityRole="button" accessibilityLabel="고객 관리 열기" style={pressFeedback(styles.back)}
                onPress={openCustomerList}><Text style={styles.link}>고객 관리 ›</Text></Pressable>
            </View>
            {dashboard.cards.length === 0
              ? <Text style={styles.emptyState}>아직 만든 카드가 없어요.</Text>
              : dashboard.cards.map(card => <Pressable key={card.id} accessibilityRole="button"
                style={pressFeedback(styles.row)} onPress={() => openCard(card)}>
                <View style={styles.rowBody}>
                  <Text style={styles.bold}>{card.customer || card.phone.slice(-4) + ' 손님'}</Text>
                  <Text style={styles.muted}>펌 손질 안내 · {card.phone.slice(-4)}</Text>
                </View>
                <Text style={card.status === 'failed' ? styles.error : styles.muted}>
                  {card.inquiryStatus === 'answered' && !['expired', 'revoked'].includes(card.status) ? '답변 완료' : deliveryLabels[card.status]}
                </Text>
              </Pressable>)}
          </>}
          {screen === 'camera' && <>
            {permission?.granted && !cameraFault
              ? <CameraView key="capture" ref={camera} facing="back" mode="picture" style={styles.camera}
                onCameraReady={() => setCameraReady(true)} onMountError={() => {
                  setCameraReady(false);
                  setCameraFault(true);
                  setError('카메라를 열지 못했어요. 사진 없이 계속할 수 있어요.');
                }} />
              : <View style={styles.cameraEmpty}>
                <Text style={styles.muted}>{permission?.granted === false ? '카메라 권한이 필요해요.' : '카메라를 확인하고 있어요.'}</Text>
              </View>}
            <Notice error>{error}</Notice>
            <Button title={busy ? '촬영 중' : '사진 찍기'} id="shutter" disabled={busy || !cameraReady} onPress={takePhoto} />
            {permission?.granted === false && permission.canAskAgain && <Button title="카메라 권한 허용" secondary onPress={requestPermission} />}
            <Button title="사진 없이 계속" id="skip-photo" secondary disabled={busy} onPress={() => {
              setPhoto(null);
              setError('');
              setScreen('compose');
            }} />
          </>}
          {screen === 'compose' && <>
            <View style={styles.summary}>
              {photo && <Image testID="photo-preview" accessibilityLabel="시술 직후 찍은 사진"
                source={{ uri: 'data:image/jpeg;base64,' + photo }} style={styles.composePhoto} resizeMode="cover" />}
              <View style={styles.sectionHeader}>
              <View style={styles.rowBody}>
                <Text style={styles.bold}>펌 손질 안내</Text>
                <Text style={styles.muted}>{photo ? '오늘 · 시술 사진 1장' : '오늘 · 사진 없이'}</Text>
              </View>
              <Pressable accessibilityRole="button" style={pressFeedback(styles.back)} disabled={busy || checkingSend} onPress={() => launchCamera(false)}>
                <Text style={styles.muted}>{photo ? '다시 찍기' : '사진 찍기'}</Text>
              </Pressable>
              </View>
            </View>
            <Text style={styles.label}>받는 휴대폰 번호</Text>
            <TextInput testID="customer-phone" accessibilityLabel="받는 휴대폰 번호" keyboardType="phone-pad"
              placeholder="010-0000-1234" placeholderTextColor={colors.muted} editable={!busy && !checkingSend}
              value={formattedPhone(phone)} onChangeText={input => {
                const digits = input.replace(/\D/g, '').slice(0, 11);
                if (digits === phone) return;
                setPhone(digits);
                setCustomer('');
              }} style={[styles.input, styles.phoneInput]} />
            {phone.length > 0 && !selected && <Text style={styles.muted}>010으로 시작하는 번호 11자리를 입력해 주세요.</Text>}
            <Text style={styles.label}>손님 이름 (선택)</Text>
            <TextInput testID="customer-name" accessibilityLabel="손님 이름 (선택)" placeholder="비워도 보낼 수 있어요"
              placeholderTextColor={colors.muted} editable={!busy && !checkingSend} maxLength={40} autoCorrect={false}
              value={customer} onChangeText={setCustomer} style={styles.input} />
            <Text style={styles.sectionTitle}>최근 손님</Text>
            {dashboard.recent.map((recipient, index) => <Pressable key={recipient.phone + '|' + recipient.name} testID={'recent-' + index}
              accessibilityRole="button" accessibilityState={{ selected: isPicked(recipient) }}
              disabled={busy || checkingSend}
              style={pressFeedback([styles.row, isPicked(recipient) && styles.selected])}
              onPress={() => { setPhone(recipient.phone); setCustomer(recipient.name || ''); setError(''); }}>
              <View style={styles.rowBody}>
                <Text style={styles.bold}>{recipient.name || recipient.phone.slice(-4) + ' 손님'}</Text>
                <Text style={styles.muted}>최근에 보낸 손님 · {recipient.phone.slice(-4)}</Text>
              </View>
              {isPicked(recipient) && <Text style={styles.selectedMark}>선택됨</Text>}
            </Pressable>)}
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: editGuide }} style={pressFeedback(styles.guideToggle)}
              onPress={() => setEditGuide(value => !value)}>
              <Text style={styles.bold}>손님에게 보일 안내</Text>
              <Text style={styles.muted}>{editGuide ? '닫기' : '확인'}</Text>
            </Pressable>
            {editGuide && <TextInput accessibilityLabel="손질 안내" value={guide} onChangeText={setGuide}
              editable={!busy && !checkingSend} multiline maxLength={1200} style={[styles.input, styles.multiline]} />}
            <Notice error>{error}</Notice>
          </>}
          {screen === 'result' && currentCard && <>
            <Text accessibilityRole="header" testID="delivery-status" style={[styles.heading, currentCard.status === 'failed' && styles.error]}>{deliveryLabels[currentCard.status]}</Text>
            <Text style={styles.muted}>{(currentCard.customer || unnamed) + ' · '}{formattedPhone(currentCard.phone)}</Text>
            {currentCard.status === 'test_queued' && <Notice>로컬 테스트 문자함에 카드 링크가 저장됐어요.</Notice>}
            {currentCard.status === 'accepted' && <Notice>발송 요청이 접수됐어요. 손님에게 도착했는지는 확인 전이에요.</Notice>}
            {currentCard.status === 'checking' && <Notice>다시 보내기 전에 발송 상태를 확인해 주세요.</Notice>}
            {currentCard.status === 'expired' && <Notice>손님에게 다시 안내하려면 새 카드를 만들어 주세요.</Notice>}
            {currentInquiryStatus && !inactiveCard &&
              <Button title="문의와 답변 보기" secondary disabled={busy} onPress={() => openInquiry(currentCard.id)} />}
            {cardOrigin === 'calendar' && <Button title="이 손님에게 새 카드 작성" secondary disabled={busy}
              onPress={() => launchCamera(true, currentCard)} />}
            {currentCard.status === 'failed' && <Button loading={retrying} title={retrying ? '다시 보내는 중' : '같은 카드 다시 보내기'} disabled={busy} onPress={() => cardAction('retry')} />}
            {['sending', 'checking'].includes(currentCard.status) && <Button title="상태 새로고침" secondary disabled={busy} onPress={() => cardAction('refresh')} />}
            {!inactiveCard && <>
              <Button title="카드 링크 공유" secondary disabled={busy} onPress={shareCard} />
              <Button title={confirmRevoke ? '이 링크 차단하기' : '링크 차단'} secondary disabled={busy}
                onPress={() => confirmRevoke ? cardAction('revoke') : setConfirmRevoke(true)} />
            </>}
            <Notice>{actionNote}</Notice>
            <Notice error>{error}</Notice>
            <Button title={cardOrigins[cardOrigin] || '홈으로'} id="go-home" disabled={busy} onPress={() => navigate(cardOrigin)} />
          </>}
          {screen === 'inquiry' && inquiryCard && <>
            <View>
              <Text style={styles.heading}>{inquiryCard.customer || inquiryCard.phone.slice(-4) + ' 손님'}</Text>
              <Text style={styles.muted}>펌 손질 안내 · {inquiryCard.phone.slice(-4)}</Text>
            </View>
            {(inquiryCard.visitPhoto || inquiryCard.inquiry.photo) && <View style={styles.photoRow}>
              <ThreadPhoto id="inquiry-visit-photo" label="시술 직후 사진" uri={inquiryCard.visitPhoto} onOpen={setExpandedPhoto} />
              <ThreadPhoto id="inquiry-customer-photo" label="손님이 보낸 사진" uri={inquiryCard.inquiry.photo} onOpen={setExpandedPhoto} />
            </View>}
            <View style={styles.guideNote}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>손님이 보낸 문의</Text>
              <Text style={styles.bodyText}>{inquiryCard.inquiry.question}</Text>
            </View>
            {inquiryCard.inquiry.answer === null ? <>
              <Text style={styles.label}>손님에게 보낼 답변</Text>
              <TextInput testID="inquiry-reply" accessibilityLabel="손님에게 보낼 답변" multiline maxLength={1200}
                editable={!busy} value={reply} onChangeText={setReply} style={[styles.input, styles.multiline]} />
              <Button title={busy ? '답변 저장 중' : '답변 보내기'} id="send-inquiry-reply" loading={busy} disabled={busy || !reply.trim()} onPress={sendReply} />
            </> : <>
              <View style={[styles.guideNote, styles.successNote]}>
                <Text accessibilityRole="header" testID="inquiry-answered" style={[styles.sectionTitle, styles.successText]}>답변 완료</Text>
                <Text style={styles.bodyText}>{inquiryCard.inquiry.answer}</Text>
                <Notice>손님이 받은 카드에서 답변을 확인할 수 있어요.</Notice>
              </View>
              <Notice error={inquiryCard.inquiry.notification === 'failed'}>
                {inquiryCard.inquiry.notification === 'failed' ? '답변 알림 발송에 실패했어요.' :
                  deliveryLabels[inquiryCard.inquiry.notification]}
              </Notice>
            </>}
            <View style={styles.guideNote}>
              <Text style={styles.bold}>보냈던 손질 안내</Text>
              <Text style={styles.bodyText}>{inquiryCard.guide}</Text>
            </View>
            <Notice error>{error}</Notice>
          </>}
          </Animated.View>
        </ScrollView>
        {screen === 'compose' && <View style={styles.sendBar}>
          <Button id="send-card" loading={busy} disabled={busy || (!checkingSend && (!selected || !guide.trim()))}
            title={busy ? '보내는 중' : checkingSend ? '같은 카드 상태 확인' : selected ? formattedPhone(phone) + '로 보내기' : '카드 보내기'}
            onPress={sendCard} />
        </View>}
      </View>
    </KeyboardAvoidingView>
    {menuOpen && <NavigationDrawer screen={screen} reducedMotion={reducedMotion} wide={counter}
      onDismiss={destination => {
        if (destination === 'customers') openCustomerList();
        else if (destination === 'installation') openInstallation();
        else if (destination) navigate(destination);
        else setMenuOpen(false);
      }} />}
    {expandedPhoto && <Modal visible onRequestClose={() => setExpandedPhoto(null)} animationType={reducedMotion ? 'none' : 'fade'}>
      <SafeAreaView style={styles.photoModal}>
        <Text style={styles.sectionTitle}>{expandedPhoto.label}</Text>
        <Image accessibilityLabel={expandedPhoto.label} resizeMode="contain" source={{ uri: expandedPhoto.uri }} style={styles.expandedImage} />
        <Button title="닫기" secondary onPress={() => setExpandedPhoto(null)} />
      </SafeAreaView>
    </Modal>}
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider><AppContent /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  menuButton: { borderRadius: 10, width: 44, height: 44, gap: 4, justifyContent: 'center', alignItems: 'center' },
  menuLine: { width: 20, height: 2, backgroundColor: colors.ink, borderRadius: 1 },
  menuShade: { backgroundColor: 'rgba(17, 24, 39, .36)' },
  menuFrame: { flex: 1, alignSelf: 'center', width: '100%', maxWidth: 500, overflow: 'hidden' },
  menuPanel: { height: '100%', backgroundColor: colors.white, borderRightWidth: 1, borderColor: colors.line },
  menuContent: { flexGrow: 1, padding: 18, gap: 8 },
  menuSettings: { marginTop: 'auto' },
  safe: { flex: 1, backgroundColor: colors.surface },
  fill: { flex: 1 },
  shell: { flex: 1, alignSelf: 'center', width: '100%', maxWidth: 500, backgroundColor: colors.white },
  counterWidth: { maxWidth: 1440 },
  customerWidth: { maxWidth: 880 },
  counterCamera: { borderRadius: 10, minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20,
    minHeight: 62, borderBottomWidth: 1, borderBottomColor: colors.line, backgroundColor: colors.white },
  brand: { flex: 1, fontSize: 20, fontWeight: '800', color: colors.ink, letterSpacing: -0.65 },
  mode: { fontSize: 13, color: colors.primaryPressed, backgroundColor: colors.tint, borderRadius: 12, paddingHorizontal: 9, paddingVertical: 5 },
  content: { padding: 20, paddingBottom: 24, gap: 14 },
  settingsGroup: { ...cardSurface, padding: 16, gap: 8 },
  heroButton: { minHeight: 88, borderRadius: 20 },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  countBadge: { backgroundColor: colors.waitingSurface, color: colors.waiting, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12 },
  inboxThumb: { width: 72, height: 90, borderRadius: 12, backgroundColor: colors.skeleton },
  placeholder: { justifyContent: 'center', alignItems: 'center' },
  absentPhoto: { borderStyle: 'dashed', borderColor: colors.fieldBorder, borderWidth: 1 },
  loadingPanel: { ...cardSurface, padding: 16, gap: 10 },
  loadingLine: { width: '82%', height: 13, backgroundColor: colors.skeleton, borderRadius: 5 },
  phoneInput: { fontSize: 30, lineHeight: 38, fontWeight: '700' },
  composePhoto: { width: '100%', height: 180, borderRadius: 12 },
  heading: { color: colors.ink, fontSize: 27, lineHeight: 35, fontWeight: '800', letterSpacing: -0.8 },
  sectionTitle: { color: colors.ink, fontSize: 17, fontWeight: '700' },
  bold: { fontSize: 16, fontWeight: '600', color: colors.ink },
  label: { color: colors.muted, fontWeight: '600', fontSize: 14 },
  muted: { color: colors.muted, fontSize: 14 },
  emptyState: { ...cardSurface, padding: 14, color: colors.muted, fontSize: 14 },
  error: { color: colors.error },
  link: { color: colors.primaryPressed, fontSize: 14, fontWeight: '700' },
  notice: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  button: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', minHeight: 54, borderRadius: 14, padding: 11, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.primary },
  buttonText: { color: colors.white, fontSize: 15, fontWeight: '700', textAlign: 'center' },
  secondaryButton: { backgroundColor: colors.white, borderColor: colors.line },
  disabledButton: { backgroundColor: colors.surface, borderColor: colors.line },
  secondaryText: { color: colors.ink },
  disabledText: { color: colors.muted },
  pressedButton: { backgroundColor: colors.primaryPressed, borderColor: colors.primaryPressed },
  pressedSecondary: { backgroundColor: colors.tint, borderColor: colors.highlightBorder },
  back: { borderRadius: 8, paddingVertical: 9, minHeight: 44, justifyContent: 'center' },
  input: { ...fieldChrome, padding: 11, minHeight: 46, fontSize: 16 },
  multiline: { minHeight: 87, textAlignVertical: 'top' },
  camera: { width: '100%', aspectRatio: 1.1, borderRadius: 14, overflow: 'hidden' },
  cameraEmpty: { width: '100%', aspectRatio: 1.1, borderRadius: 14, backgroundColor: colors.skeleton,
    alignItems: 'center', justifyContent: 'center' },
  summary: { ...cardSurface, alignItems: 'stretch', gap: 12, padding: 12 },
  thumb: { width: 56, height: 56, borderRadius: 8, backgroundColor: colors.skeleton },
  row: { ...cardSurface, minHeight: 60, padding: 12, gap: 8, flexDirection: 'row', alignItems: 'center' },
  rowBody: { flex: 1, gap: 2, minWidth: 0 },
  selected: { borderColor: colors.primary, backgroundColor: colors.tint },
  selectedText: { color: colors.primaryPressed },
  selectedMark: { color: colors.primaryPressed, fontSize: 13, fontWeight: '700' },
  guideToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line },
  sendBar: { padding: 12, paddingHorizontal: 20, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.white },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  photoRow: { flexDirection: 'row', gap: 8 },
  threadPhoto: { flex: 1, minWidth: 0, gap: 5 },
  threadImage: { aspectRatio: 3 / 4, width: '100%', backgroundColor: colors.skeleton, borderRadius: 9 },
  guideNote: { ...cardSurface, padding: 14, gap: 6, backgroundColor: colors.surface },
  successNote: { backgroundColor: colors.successSurface, borderColor: '#BBF7D0' },
  successText: { color: colors.success },
  bodyText: { color: colors.muted, fontSize: 15, lineHeight: 24 },
  photoModal: { flex: 1, padding: 16, gap: 12, backgroundColor: colors.white },
  expandedImage: { flex: 1, width: '100%' }
});
