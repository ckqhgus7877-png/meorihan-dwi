const loginDialog = document.querySelector('#login-dialog');
const storeDestinations = [
  ['ios', document.documentElement.dataset.appStoreUrl, 'apps.apple.com'],
  ['android', document.documentElement.dataset.googlePlayUrl, 'play.google.com']
];
for (const [platform, destination, host] of storeDestinations) {
  if (!destination || !URL.canParse(destination)) continue;
  const url = new URL(destination);
  if (url.protocol !== 'https:' || url.hostname !== host || url.username || url.password) continue;
  const link = document.querySelector('[data-store="' + platform + '"]');
  link.href = url.href;
  link.removeAttribute('aria-disabled');
  link.querySelector('small').textContent = '다운로드';
}

if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('seen');
        observer.unobserve(entry.target);
      }
    }
  }, { threshold: 0.18 });
  document.querySelectorAll('.feature').forEach(section => observer.observe(section));
}
const designerLink = document.querySelector('#designer-link');
const localPreview = ['localhost', '127.0.0.1'].includes(location.hostname);
const designerUrl = document.documentElement.dataset.designerUrl ||
  (localPreview ? 'http://' + location.hostname + ':8081/' : '');

if (designerUrl) {
  designerLink.href = designerUrl;
  designerLink.hidden = false;
  document.querySelector('#login-note').hidden = true;
}
for (const button of document.querySelectorAll('[data-login]')) {
  button.addEventListener('click', () => loginDialog.showModal());
}
document.querySelector('#login-pricing-link').addEventListener('click', () => loginDialog.close());

const inquiryDestination = document.documentElement.dataset.installInquiryUrl;
if (inquiryDestination) {
  try {
    const url = new URL(inquiryDestination);
    if (url.protocol === 'https:' && !url.username && !url.password) {
      document.querySelector('#installation-inquiry-link').href = url.href;
      document.querySelector('#installation-contact-available').hidden = false;
      document.querySelector('#installation-contact-unavailable').hidden = true;
    }
  } catch {
    // Keep the unavailable message when no valid inquiry link is configured.
  }
}

const ask = document.querySelector('#open-question');
const form = document.querySelector('#question-demo');
const thread = document.querySelector('#thread-demo');
const answer = document.querySelector('#answer-demo');
const waiting = document.querySelector('#waiting');
const showAnswer = document.querySelector('#show-answer');
const error = document.querySelector('#demo-error');

ask.addEventListener('click', () => {
  ask.hidden = true;
  form.hidden = false;
  form.elements.question.focus();
});

form.addEventListener('submit', event => {
  event.preventDefault();
  const question = form.elements.question.value.trim();
  const photo = form.elements.photo.files[0];
  if (!question || photo?.size > 10 * 1024 * 1024) {
    error.textContent = question ? '10MB 이하의 사진을 선택해 주세요.' : '문의 내용을 적어 주세요.';
    error.hidden = false;
    return;
  }
  document.querySelector('#question-text').textContent = question;
  document.querySelector('#photo-text').hidden = !photo;
  form.hidden = true;
  thread.hidden = false;
  showAnswer.focus();
});

showAnswer.addEventListener('click', () => {
  waiting.hidden = true;
  showAnswer.hidden = true;
  answer.hidden = false;
  answer.focus();
});

document.querySelector('#reset-demo').addEventListener('click', () => {
  form.reset();
  form.hidden = true;
  thread.hidden = true;
  answer.hidden = true;
  error.hidden = true;
  ask.hidden = false;
  waiting.hidden = false;
  showAnswer.hidden = false;
  ask.focus();
});

const salesPreview = document.querySelector('.sales-preview');
const salesPeriods = salesPreview.querySelector('.sales-periods');
const salesGrid = salesPreview.querySelector('.sales-preview-grid');
const salesTransactions = salesPreview.querySelector('#sales-preview-transactions');
const sampleSales = [
  { period: 'today', service: '웨이브 펌', method: 'card', amount: 125000 },
  { period: 'today', service: '뿌리 염색', method: 'transfer', amount: 55000 },
  { period: 'today', service: '커트', method: 'cash', amount: 35000 },
  { period: 'week', service: '볼륨 펌', method: 'card', amount: 140000 },
  { period: 'week', service: '클리닉', method: 'card', amount: 85000 },
  { period: 'week', service: '커트', method: 'transfer', amount: 35000 },
  { period: 'month', service: '전체 염색', method: 'card', amount: 110000 },
  { period: 'month', service: '웨이브 펌', method: 'card', amount: 125000 },
  { period: 'month', service: '클리닉', method: 'cash', amount: 85000 }
];
const salesPeriodLabels = { today: '오늘', week: '이번 주', month: '이번 달' };
const salesMethodLabels = { card: '카드', cash: '현금', transfer: '계좌이체' };
const periodOrder = Object.keys(salesPeriodLabels);
const won = new Intl.NumberFormat('ko-KR');
const salesAmount = amount => won.format(amount) + '원';

function renderSalesPreview(period) {
  const includedPeriods = periodOrder.slice(0, periodOrder.indexOf(period) + 1);
  const transactions = sampleSales.filter(sale => includedPeriods.includes(sale.period));
  const totals = { card: 0, cash: 0, transfer: 0 };
  for (const sale of transactions) totals[sale.method] += sale.amount;

  salesPreview.querySelector('#sales-summary-label').textContent = salesPeriodLabels[period] + ' 매출';
  salesPreview.querySelector('#sales-summary-amount').textContent = salesAmount(totals.card + totals.cash + totals.transfer);
  salesPreview.querySelector('#sales-summary-count').textContent = '거래 ' + transactions.length + '건';
  for (const cell of salesPreview.querySelectorAll('[data-sales-method]')) {
    cell.textContent = salesAmount(totals[cell.dataset.salesMethod]);
  }

  const rows = transactions.slice(0, 4).map(sale => {
    const row = document.createElement('li');
    const service = document.createElement('div');
    const name = document.createElement('strong');
    const method = document.createElement('small');
    const amount = document.createElement('span');
    name.textContent = sale.service;
    method.textContent = salesMethodLabels[sale.method];
    amount.textContent = salesAmount(sale.amount);
    service.append(name, method);
    row.append(service, amount);
    return row;
  });
  salesTransactions.replaceChildren(...rows);
}

salesPeriods.addEventListener('change', event => renderSalesPreview(event.target.value));
renderSalesPreview(salesPeriods.querySelector(':checked').value);
salesPeriods.hidden = false;
salesGrid.hidden = false;
