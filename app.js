// ==========================================
// PaceVault PWA - Core Application Logic
// ==========================================

const DB_NAME = 'PaceVaultDB';
const DB_VERSION = 1;
const STORE_NAME = 'records';

let db = null;
let allRecords = [];
let currentUploadedImageBase64 = null;
let selectedRecordId = null;
let trendChartInstance = null;
let doughnutChartInstance = null;
let deferredInstallPrompt = null;

// ------------------------------------------
// 1. Service Worker & PWA 설치 이벤트 등록
// ------------------------------------------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Service Worker 등록 실패:', err);
    });
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById('installBtn').classList.remove('hidden');
});

document.getElementById('installBtn').addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const { outcome } = await deferredInstallPrompt.userChoice;
  if (outcome === 'accepted') {
    showToast('앱이 홈 화면에 설치되었습니다!');
  }
  deferredInstallPrompt = null;
  document.getElementById('installBtn').classList.add('hidden');
});

// ------------------------------------------
// 2. IndexedDB 로컬 데이터베이스 관리
// ------------------------------------------
function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('date', 'date', { unique: false });
        store.createIndex('sportType', 'sportType', { unique: false });
      }
    };
    request.onsuccess = (e) => {
      db = e.target.result;
      resolve(db);
    };
    request.onerror = (e) => reject(e.target.error);
  });
}

function getAllRecordsFromDB() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      const sorted = req.result.sort((a, b) => new Date(b.date) - new Date(a.date));
      resolve(sorted);
    };
    req.onerror = () => reject(req.error);
  });
}

function saveRecordToDB(record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function deleteRecordFromDB(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ------------------------------------------
// 3. 유틸리티 (시간, 페이스, 이미지 압축)
// ------------------------------------------
function formatSecondsToHMS(totalSec) {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = Math.floor(totalSec % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatPace(totalSec, distanceKm) {
  if (!distanceKm || distanceKm <= 0 || !totalSec || totalSec <= 0) return `-'--"/km`;
  const secPerKm = totalSec / distanceKm;
  const min = Math.floor(secPerKm / 60);
  const sec = Math.round(secPerKm % 60);
  if (sec === 60) return `${min + 1}'00"/km`;
  return `${min}'${String(sec).padStart(2, '0')}"/km`;
}

function calcSpeedKmh(totalSec, distanceKm) {
  if (!distanceKm || distanceKm <= 0 || !totalSec || totalSec <= 0) return 0;
  return Number((distanceKm / (totalSec / 3600)).toFixed(2));
}

function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    toast.classList.add('hidden');
  }, 2800);
}

// 기록증 이미지 리사이징 및 압축 (IndexedDB 용량 최적화)
function compressImage(file, maxWidth = 1400, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = event.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// OCR 인식률 향상을 위한 전처리 (그레이스케일 + 대비 강화 + 확대)
function preprocessImageForOCR(dataUrl, mode = 'high_contrast') {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.max(1.5, Math.min(2.5, 1800 / Math.max(img.width, 1)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      const contrast = mode === 'threshold' ? 1.8 : 1.35;
      const factor = (259 * (contrast * 100 + 255)) / (255 * (259 - contrast * 100));

      for (let i = 0; i < d.length; i += 4) {
        let gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        gray = factor * (gray - 128) + 128;
        if (mode === 'threshold') {
          gray = gray > 145 ? 255 : 0;
        } else {
          gray = Math.max(0, Math.min(255, gray));
        }
        d[i] = d[i + 1] = d[i + 2] = gray;
      }
      ctx.putImageData(imgData, 0, 0);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

// ------------------------------------------
// 4. OCR 텍스트 인식 및 기록증 파싱 엔진
// ------------------------------------------
function normalizeOcrConfusions(str) {
  return str
    .replace(/[OоО]/g, (m, idx, full) => {
      const prev = full[idx - 1] || '';
      const next = full[idx + 1] || '';
      return /\d/.test(prev) || /\d/.test(next) ? '0' : m;
    })
    .replace(/[lI|]/g, (m, idx, full) => {
      const prev = full[idx - 1] || '';
      const next = full[idx + 1] || '';
      return /\d/.test(prev) && /\d/.test(next) ? '1' : m;
    });
}

function parseCertificateText(rawText) {
  const cleanedRaw = normalizeOcrConfusions(rawText);
  const lines = cleanedRaw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const result = {
    eventName: '',
    date: '',
    sportType: '마라톤',
    courseCategory: '직접입력',
    distanceKm: null,
    hours: 0,
    minutes: null,
    seconds: null,
    bibNumber: '',
    rankInfo: '',
    avgHeartRate: null,
    calories: null
  };

  // 1) 날짜 추출 (YYYY.MM.DD / YYYY-MM-DD / YYYY/MM/DD / YYYY년 MM월 DD일 / YY.MM.DD)
  const datePatterns = [
    /(20\d{2})\s*[.\-\/년\s]+\s*(0?[1-9]|1[0-2])\s*[.\-\/월\s]+\s*(0?[1-9]|[12]\d|3[01])/,
    /\b(\d{2})[.\-](\d{2})[.\-](\d{2})\b/
  ];
  for (const pat of datePatterns) {
    const m = cleanedRaw.match(pat);
    if (m) {
      let y = m[1];
      if (y.length === 2) y = (Number(y) > 70 ? '19' : '20') + y;
      result.date = `${y}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
      break;
    }
  }

  // 2) 운동 종목 추론
  if (/사이클|라이딩|그란폰도|cycle|cycling|granfondo|bike/i.test(cleanedRaw)) {
    result.sportType = '사이클';
  } else if (/수영|swim|swimming|오픈워터/i.test(cleanedRaw)) {
    result.sportType = '수영';
  } else if (/철인|트라이애슬론|triathlon|ironman/i.test(cleanedRaw)) {
    result.sportType = '철인3종';
  } else if (/트레일|등산|산악|trail|hiking/i.test(cleanedRaw)) {
    result.sportType = '등산/트레일';
  }

  // 3) 코스 및 거리 추출
  if (/42\s*[.,]\s*195|풀코스|full\s*course|\bfull\b/i.test(cleanedRaw)) {
    result.courseCategory = 'Full (42.195km)';
    result.distanceKm = 42.195;
  } else if (/21\s*[.,]\s*0975|21\s*[.,]\s*1|하프|half/i.test(cleanedRaw)) {
    result.courseCategory = 'Half (21.0975km)';
    result.distanceKm = 21.0975;
  } else if (/10\s*(?:km|k|킬로)/i.test(cleanedRaw)) {
    result.courseCategory = '10K (10km)';
    result.distanceKm = 10.0;
  } else if (/5\s*(?:km|k|킬로)/i.test(cleanedRaw)) {
    result.courseCategory = '5K (5km)';
    result.distanceKm = 5.0;
  } else {
    const distMatch = cleanedRaw.match(/(\d{1,3}(?:[.,]\d{1,3})?)\s*(?:km|킬로)/i);
    if (distMatch) {
      result.distanceKm = parseFloat(distMatch[1].replace(',', '.'));
    }
  }

  // 4) 완주 시간 추출 (HH:MM:SS, HH시 MM분 SS초, 03h 45m 12s, MM:SS.ms 등)
  const timeCandidates = [];
  const hmsRegex = /(\d{1,2})\s*[:：시hH]\s*([0-5]?\d)\s*[:：분mM]\s*([0-5]?\d)(?:\s*[.,]\d+)?\s*(?:초|s|S)?/g;
  for (const line of lines) {
    const isRecordLine = /net|기록|완주|record|time|official|gross|fin/i.test(line);
    const isPaceLine = /pace|페이스|\/km|분\/km/i.test(line);
    if (isPaceLine) continue;

    const matchesInLine = [...line.matchAll(hmsRegex)];
    for (const m of matchesInLine) {
      const hh = parseInt(m[1], 10);
      const mm = parseInt(m[2], 10);
      const ss = parseInt(m[3], 10);
      // 페이스(보통 3~12분대, 시가 0이면서 15분 미만)와 구분
      if (hh === 0 && mm < 15 && (!result.distanceKm || result.distanceKm > 5)) continue;
      const totalSec = hh * 3600 + mm * 60 + ss;
      if (totalSec > 0 && totalSec < 48 * 3600) {
        let score = 1;
        if (/net/i.test(line)) score += 5;
        if (isRecordLine) score += 3;
        if (hh > 0) score += 2;
        timeCandidates.push({ hh, mm, ss, totalSec, score });
      }
    }
  }

  if (timeCandidates.length === 0) {
    // MM:SS 또는 MM분 SS초 fallback
    const msMatches = [...cleanedRaw.matchAll(/\b([1-5]?\d)\s*[:：분]\s*([0-5]\d)\b/g)];
    for (const m of msMatches) {
      const mm = parseInt(m[1], 10);
      const ss = parseInt(m[2], 10);
      if (mm * 60 + ss >= 60) {
        result.hours = 0;
        result.minutes = mm;
        result.seconds = ss;
        break;
      }
    }
  } else {
    timeCandidates.sort((a, b) => b.score - a.score || b.totalSec - a.totalSec);
    result.hours = timeCandidates[0].hh;
    result.minutes = timeCandidates[0].mm;
    result.seconds = timeCandidates[0].ss;
  }

  // 5) 배번호 (Bib) 추출
  const bibMatch = cleanedRaw.match(/(?:배번호|참가번호|bib|no\.?|번호)\s*[:：#]?\s*([A-Z0-9\-]{2,12})/i);
  if (bibMatch) {
    result.bibNumber = bibMatch[1].trim();
  }

  // 6) 순위 추출
  const rankMatch = cleanedRaw.match(/(?:전체순위|순위|rank|overall|종목순위)\s*[:：]?\s*([0-9]+\s*(?:위|\/\s*[0-9]+)?)/i);
  if (rankMatch) {
    result.rankInfo = rankMatch[1].trim();
  }

  // 7) 심박수 / 칼로리 추출
  const hrMatch = cleanedRaw.match(/(?:심박|hr|bpm)\s*[:：]?\s*(\d{2,3})/i);
  if (hrMatch) {
    const hrVal = parseInt(hrMatch[1], 10);
    if (hrVal >= 45 && hrVal <= 230) result.avgHeartRate = hrVal;
  }

  const calMatch = cleanedRaw.match(/(?:칼로리|kcal|cal)\s*[:：]?\s*(\d{2,5})/i);
  if (calMatch) {
    result.calories = parseInt(calMatch[1], 10);
  }

  // 8) 대회명 추정
  const ignoreWords = /^(기록증|완주증|certificate|record|official|net\s*time|gross\s*time|이름|성명|배번호|순위|날짜|일자|코스|기록)$/i;
  const eventLine = lines.find((l) =>
    !ignoreWords.test(l) &&
    /(마라톤|대회|레이스|런|러닝|그란폰도|트라이애슬론|marathon|run|race|challenge|festival|cup|open)/i.test(l)
  );
  if (eventLine) {
    result.eventName = eventLine.replace(/[^가-힣a-zA-Z0-9\s\-_()·]/g, '').trim().slice(0, 50);
  } else {
    const meaningful = lines.find((l) => !ignoreWords.test(l) && !/^\d+[.:\-]\d+/.test(l) && l.length >= 3);
    if (meaningful) result.eventName = meaningful.slice(0, 45);
  }

  return result;
}

// ------------------------------------------
// 5. UI 이벤트 및 이미지 업로드 / OCR 실행
// ------------------------------------------
const uploadZone = document.getElementById('uploadZone');
const certImageInput = document.getElementById('certImageInput');
const selectImgBtn = document.getElementById('selectImgBtn');
const runOcrBtn = document.getElementById('runOcrBtn');
const certPreviewImg = document.getElementById('certPreviewImg');
const uploadPlaceholder = document.getElementById('uploadPlaceholder');

uploadZone.addEventListener('click', () => certImageInput.click());
selectImgBtn.addEventListener('click', () => certImageInput.click());

certImageInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const compressedDataUrl = await compressImage(file);
    currentUploadedImageBase64 = compressedDataUrl;
    certPreviewImg.src = compressedDataUrl;
    certPreviewImg.classList.remove('hidden');
    uploadPlaceholder.classList.add('hidden');
    runOcrBtn.disabled = false;
    showToast('기록증 이미지가 준비되었습니다. [텍스트 인식]을 눌러주세요.');
  } catch (err) {
    console.error(err);
    showToast('이미지를 불러오는 중 오류가 발생했습니다.');
  }
});

function applyParsedToForm(parsed) {
  if (parsed.eventName) document.getElementById('eventName').value = parsed.eventName;
  if (parsed.date) document.getElementById('eventDate').value = parsed.date;
  if (parsed.sportType) document.getElementById('sportType').value = parsed.sportType;
  if (parsed.courseCategory) document.getElementById('courseCategory').value = parsed.courseCategory;
  if (parsed.distanceKm) document.getElementById('distanceKm').value = parsed.distanceKm;
  if (parsed.hours !== null && parsed.hours !== undefined) document.getElementById('timeHours').value = parsed.hours;
  if (parsed.minutes !== null && parsed.minutes !== undefined) document.getElementById('timeMinutes').value = parsed.minutes;
  if (parsed.seconds !== null && parsed.seconds !== undefined) document.getElementById('timeSeconds').value = parsed.seconds;
  if (parsed.bibNumber) document.getElementById('bibNumber').value = parsed.bibNumber;
  if (parsed.rankInfo) document.getElementById('rankInfo').value = parsed.rankInfo;
  if (parsed.avgHeartRate) document.getElementById('avgHeartRate').value = parsed.avgHeartRate;
  if (parsed.calories) document.getElementById('calories').value = parsed.calories;
  updateLiveCalcPreview();
}

runOcrBtn.addEventListener('click', async () => {
  if (!currentUploadedImageBase64) return;
  const progressBox = document.getElementById('ocrProgressBox');
  const statusText = document.getElementById('ocrStatusText');
  const percentText = document.getElementById('ocrPercentText');
  const progressBar = document.getElementById('ocrProgressBar');

  progressBox.classList.remove('hidden');
  runOcrBtn.disabled = true;

  try {
    statusText.textContent = '이미지 대비 및 해상도 최적화 중...';
    const processedImg = await preprocessImageForOCR(currentUploadedImageBase64, 'high_contrast');

    const worker = await Tesseract.createWorker(['kor', 'eng'], 1, {
      logger: (m) => {
        if (m.status === 'recognizing text') {
          const pct = Math.round(m.progress * 100);
          statusText.textContent = '기록증 텍스트 분석 중...';
          percentText.textContent = `${pct}%`;
          progressBar.style.width = `${pct}%`;
        } else {
          statusText.textContent = `OCR 언어 데이터 준비 중 (${m.status})...`;
        }
      }
    });

    await worker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM.AUTO
    });

    const { data: { text } } = await worker.recognize(processedImg);
    await worker.terminate();

    // 원문 표시 및 수정 가능하게 설정
    const rawBox = document.getElementById('rawOcrDetails');
    const rawTextarea = document.getElementById('rawOcrText');
    rawBox.classList.remove('hidden');
    rawBox.open = true;
    rawTextarea.value = text;

    const parsed = parseCertificateText(text);
    applyParsedToForm(parsed);

    statusText.textContent = '인식 완료! 잘못 읽힌 항목은 폼이나 원문에서 바로 수정하세요.';
    percentText.textContent = '100%';
    progressBar.style.width = '100%';
    showToast('기록증 텍스트 추출이 완료되었습니다.');
  } catch (err) {
    console.error('OCR 오류:', err);
    statusText.textContent = 'OCR 처리 중 오류가 발생했습니다. 폼에 직접 입력해 주세요.';
    showToast('텍스트 인식에 실패했습니다. 직접 입력하거나 네트워크 연결을 확인해 주세요.');
  } finally {
    runOcrBtn.disabled = false;
  }
});

// 원문 텍스트 수정 후 재추출 버튼 지원
document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'reparseOcrBtn') {
    const rawText = document.getElementById('rawOcrText').value || '';
    const parsed = parseCertificateText(rawText);
    applyParsedToForm(parsed);
    showToast('수정된 텍스트 기준으로 항목을 다시 채웠습니다.');
  }
});

// 코스 프리셋 선택 시 거리 자동 입력
document.getElementById('courseCategory').addEventListener('change', (e) => {
  const val = e.target.value;
  const distInput = document.getElementById('distanceKm');
  if (val.includes('42.195')) distInput.value = 42.195;
  else if (val.includes('21.0975')) distInput.value = 21.0975;
  else if (val.includes('10km')) distInput.value = 10;
  else if (val.includes('5km')) distInput.value = 5;
  updateLiveCalcPreview();
});

// 실시간 페이스/속도 계산 미리보기
function updateLiveCalcPreview() {
  const dist = parseFloat(document.getElementById('distanceKm').value) || 0;
  const h = parseInt(document.getElementById('timeHours').value, 10) || 0;
  const m = parseInt(document.getElementById('timeMinutes').value, 10) || 0;
  const s = parseInt(document.getElementById('timeSeconds').value, 10) || 0;
  const totalSec = h * 3600 + m * 60 + s;

  document.getElementById('previewPace').textContent = formatPace(totalSec, dist);
  document.getElementById('previewSpeed').textContent = `${calcSpeedKmh(totalSec, dist)} km/h`;
}

['distanceKm', 'timeHours', 'timeMinutes', 'timeSeconds'].forEach((id) => {
  document.getElementById(id).addEventListener('input', updateLiveCalcPreview);
});

// 폼 초기화
function resetRegistrationForm() {
  document.getElementById('recordForm').reset();
  document.getElementById('eventDate').valueAsDate = new Date();
  currentUploadedImageBase64 = null;
  certPreviewImg.src = '';
  certPreviewImg.classList.add('hidden');
  uploadPlaceholder.classList.remove('hidden');
  runOcrBtn.disabled = true;
  document.getElementById('ocrProgressBox').classList.add('hidden');
  document.getElementById('rawOcrDetails').classList.add('hidden');
  updateLiveCalcPreview();
}

document.getElementById('resetFormBtn').addEventListener('click', resetRegistrationForm);

// 기록 저장 Submit
document.getElementById('recordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const h = parseInt(document.getElementById('timeHours').value, 10) || 0;
  const m = parseInt(document.getElementById('timeMinutes').value, 10) || 0;
  const s = parseInt(document.getElementById('timeSeconds').value, 10) || 0;
  const totalSeconds = h * 3600 + m * 60 + s;
  const distanceKm = parseFloat(document.getElementById('distanceKm').value);

  if (totalSeconds <= 0 || isNaN(distanceKm) || distanceKm <= 0) {
    showToast('유효한 거리와 완주 시간을 입력해 주세요.');
    return;
  }

  const newRecord = {
    id: 'rec_' + Date.now(),
    eventName: document.getElementById('eventName').value.trim(),
    sportType: document.getElementById('sportType').value,
    date: document.getElementById('eventDate').value,
    courseCategory: document.getElementById('courseCategory').value,
    distanceKm,
    totalSeconds,
    paceSecPerKm: totalSeconds / distanceKm,
    speedKmh: calcSpeedKmh(totalSeconds, distanceKm),
    bibNumber: document.getElementById('bibNumber').value.trim(),
    rankInfo: document.getElementById('rankInfo').value.trim(),
    avgHeartRate: document.getElementById('avgHeartRate').value ? Number(document.getElementById('avgHeartRate').value) : null,
    calories: document.getElementById('calories').value ? Number(document.getElementById('calories').value) : null,
    memo: document.getElementById('memo').value.trim(),
    certificateImage: currentUploadedImageBase64,
    createdAt: new Date().toISOString()
  };

  await saveRecordToDB(newRecord);
  allRecords = await getAllRecordsFromDB();
  resetRegistrationForm();
  refreshAllViews();
  switchTab('tab-vault');
  showToast('운동 기록과 기록증이 저장되었습니다!');
});

// ------------------------------------------
// 6. 대시보드 통계 & Chart.js 시각화
// ------------------------------------------
function renderDashboard() {
  const sportFilter = document.getElementById('dashboardSportFilter').value;
  const metric = document.getElementById('chartMetricSelect').value;

  const filtered = sportFilter === 'ALL'
    ? allRecords
    : allRecords.filter((r) => r.sportType === sportFilter);

  // KPI 계산
  document.getElementById('kpiTotalCount').textContent = `${filtered.length}회`;
  if (filtered.length > 0) {
    document.getElementById('kpiRecentDate').textContent = `최근: ${filtered[0].date}`;
    const totalDist = filtered.reduce((acc, r) => acc + r.distanceKm, 0);
    document.getElementById('kpiTotalDistance').textContent = `${totalDist.toFixed(1)} km`;
    document.getElementById('kpiAvgDistance').textContent = `평균 ${(totalDist / filtered.length).toFixed(1)} km`;

    // 최고 평균 페이스
    const bestPaceRec = [...filtered].sort((a, b) => a.paceSecPerKm - b.paceSecPerKm)[0];
    document.getElementById('kpiBestPace').textContent = formatPace(bestPaceRec.totalSeconds, bestPaceRec.distanceKm);
    document.getElementById('kpiBestEvent').textContent = bestPaceRec.eventName;

    // 최장 거리 또는 최고 기록
    const longestRec = [...filtered].sort((a, b) => b.distanceKm - a.distanceKm)[0];
    document.getElementById('kpiBestTime').textContent = formatSecondsToHMS(longestRec.totalSeconds);
    document.getElementById('kpiBestCategory').textContent = `${longestRec.distanceKm}km (${longestRec.eventName})`;
  } else {
    document.getElementById('kpiRecentDate').textContent = '최근 기록 없음';
    document.getElementById('kpiTotalDistance').textContent = '0.0 km';
    document.getElementById('kpiAvgDistance').textContent = '평균 0.0 km';
    document.getElementById('kpiBestPace').textContent = `-'--"/km`;
    document.getElementById('kpiBestEvent').textContent = '-';
    document.getElementById('kpiBestTime').textContent = '--:--:--';
    document.getElementById('kpiBestCategory').textContent = '-';
  }

  // 주요 코스별 PB 배지
  renderCoursePBs(allRecords);

  // 시계열 변화 추이 차트 (과거 -> 최신순 정렬)
  const chronological = [...filtered].sort((a, b) => new Date(a.date) - new Date(b.date));
  const labels = chronological.map((r) => `${r.date.slice(2)} (${r.eventName.slice(0, 8)})`);
  let dataPoints = [];
  let datasetLabel = '';
  let lineColor = '#10b981';

  if (metric === 'pace') {
    dataPoints = chronological.map((r) => Number((r.paceSecPerKm / 60).toFixed(2)));
    datasetLabel = '평균 페이스 (분/km - 낮을수록 빠름)';
    lineColor = '#10b981';
  } else if (metric === 'speed') {
    dataPoints = chronological.map((r) => r.speedKmh);
    datasetLabel = '평균 속도 (km/h)';
    lineColor = '#38bdf8';
  } else if (metric === 'distance') {
    dataPoints = chronological.map((r) => r.distanceKm);
    datasetLabel = '운동 거리 (km)';
    lineColor = '#f59e0b';
  } else {
    dataPoints = chronological.map((r) => Number((r.totalSeconds / 60).toFixed(1)));
    datasetLabel = '완주 시간 (분)';
    lineColor = '#a78bfa';
  }

  const hintEl = document.getElementById('chartHintText');
  hintEl.textContent = chronological.length >= 2
    ? `총 ${chronological.length}개의 기록 변화 추이입니다.`
    : '기록을 2개 이상 등록하면 추이 그래프가 더욱 선명하게 표시됩니다.';

  if (trendChartInstance) trendChartInstance.destroy();
  const ctxTrend = document.getElementById('trendChart').getContext('2d');
  trendChartInstance = new Chart(ctxTrend, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: datasetLabel,
          data: dataPoints,
          borderColor: lineColor,
          backgroundColor: lineColor + '26',
          borderWidth: 2.5,
          pointRadius: 5,
          pointHoverRadius: 7,
          fill: true,
          tension: 0.28
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: '#cbd5e1', font: { size: 12 } } }
      },
      scales: {
        x: {
          ticks: { color: '#94a3b8', font: { size: 11 } },
          grid: { color: 'rgba(148,163,184,0.1)' }
        },
        y: {
          reverse: metric === 'pace', // 페이스는 낮을수록 위쪽에 표시
          ticks: { color: '#94a3b8', font: { size: 11 } },
          grid: { color: 'rgba(148,163,184,0.1)' }
        }
      }
    }
  });

  // 종목별 분포 도넛 차트
  const sportCounts = {};
  allRecords.forEach((r) => {
    sportCounts[r.sportType] = (sportCounts[r.sportType] || 0) + 1;
  });

  if (doughnutChartInstance) doughnutChartInstance.destroy();
  const ctxDoughnut = document.getElementById('sportDoughnutChart').getContext('2d');
  doughnutChartInstance = new Chart(ctxDoughnut, {
    type: 'doughnut',
    data: {
      labels: Object.keys(sportCounts).length ? Object.keys(sportCounts) : ['데이터 없음'],
      datasets: [
        {
          data: Object.values(sportCounts).length ? Object.values(sportCounts) : [1],
          backgroundColor: Object.values(sportCounts).length
            ? ['#10b981', '#38bdf8', '#f59e0b', '#a78bfa', '#f43f5e', '#64748b']
            : ['#334155'],
          borderWidth: 0
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'right',
          labels: { color: '#cbd5e1', font: { size: 12 } }
        }
      }
    }
  });
}

function renderCoursePBs(records) {
  const container = document.getElementById('pbBadgesContainer');
  const targets = [
    { label: 'Full 마라톤 (42.195km)', min: 41.5, max: 43.0 },
    { label: 'Half 마라톤 (21.1km)', min: 20.8, max: 21.5 },
    { label: '10K 러닝 (10km)', min: 9.8, max: 10.3 },
    { label: '5K 러닝 (5km)', min: 4.8, max: 5.2 }
  ];

  container.innerHTML = targets
    .map((t) => {
      const matched = records.filter(
        (r) => r.sportType === '마라톤' && r.distanceKm >= t.min && r.distanceKm <= t.max
      );
      if (matched.length === 0) {
        return `
          <div class="pb-item">
            <div class="pb-course">${t.label}</div>
            <div class="pb-record">--:--:--</div>
            <div class="pb-meta">기록 없음</div>
          </div>
        `;
      }
      const best = matched.sort((a, b) => a.totalSeconds - b.totalSeconds)[0];
      return `
        <div class="pb-item">
          <div class="pb-course">${t.label}</div>
          <div class="pb-record">${formatSecondsToHMS(best.totalSeconds)}</div>
          <div class="pb-meta">${best.date} · ${formatPace(best.totalSeconds, best.distanceKm)}</div>
        </div>
      `;
    })
    .join('');
}

document.getElementById('dashboardSportFilter').addEventListener('change', renderDashboard);
document.getElementById('chartMetricSelect').addEventListener('change', renderDashboard);

// ------------------------------------------
// 7. 기록증 보관함 갤러리 & 상세 모달
// ------------------------------------------
function renderVaultList() {
  const keyword = document.getElementById('searchInput').value.trim().toLowerCase();
  const sportFilter = document.getElementById('vaultSportFilter').value;
  const listEl = document.getElementById('recordsList');

  const filtered = allRecords.filter((r) => {
    const matchSport = sportFilter === 'ALL' || r.sportType === sportFilter;
    const matchKeyword =
      !keyword ||
      r.eventName.toLowerCase().includes(keyword) ||
      (r.bibNumber && r.bibNumber.toLowerCase().includes(keyword)) ||
      (r.memo && r.memo.toLowerCase().includes(keyword));
    return matchSport && matchKeyword;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <p><strong>저장된 운동 기록증이 없습니다.</strong></p>
        <p style="font-size:0.82rem; margin-top:6px;">하단의 [기록증 등록] 탭에서 기록증을 스캔하거나 샘플 데이터를 불러오세요.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((r) => {
      const thumbHtml = r.certificateImage
        ? `<img src="${r.certificateImage}" class="record-thumb" alt="기록증" />`
        : `<div class="record-thumb">🏅</div>`;

      return `
        <article class="record-card" onclick="openRecordDetail('${r.id}')">
          ${thumbHtml}
          <div class="record-info">
            <div class="record-top-row">
              <span class="sport-tag">${r.sportType}</span>
              <span class="record-date">${r.date}</span>
            </div>
            <h3 class="record-title">${r.eventName}</h3>
            <div class="record-metrics">
              <span>거리: <strong>${r.distanceKm}km</strong></span>
              <span>기록: <strong>${formatSecondsToHMS(r.totalSeconds)}</strong></span>
              <span>페이스: <strong>${formatPace(r.totalSeconds, r.distanceKm)}</strong></span>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

document.getElementById('searchInput').addEventListener('input', renderVaultList);
document.getElementById('vaultSportFilter').addEventListener('change', renderVaultList);

window.openRecordDetail = function (id) {
  const rec = allRecords.find((r) => r.id === id);
  if (!rec) return;
  selectedRecordId = id;

  document.getElementById('modalTitle').textContent = rec.eventName;
  const imgSection = rec.certificateImage
    ? `<img src="${rec.certificateImage}" class="modal-cert-img" alt="기록증 원본 이미지" />`
    : `<p class="help-text" style="text-align:center; padding:16px; background:#0f172a; border-radius:10px;">첨부된 기록증 이미지가 없습니다.</p>`;

  document.getElementById('modalBody').innerHTML = `
    ${imgSection}
    <table class="detail-table">
      <tr><td>운동 종목</td><td><strong>${rec.sportType}</strong> (${rec.courseCategory})</td></tr>
      <tr><td>운동 날짜</td><td>${rec.date}</td></tr>
      <tr><td>완주 거리</td><td><strong>${rec.distanceKm} km</strong></td></tr>
      <tr><td>완주 시간</td><td><strong>${formatSecondsToHMS(rec.totalSeconds)}</strong></td></tr>
      <tr><td>평균 페이스</td><td>${formatPace(rec.totalSeconds, rec.distanceKm)}</td></tr>
      <tr><td>평균 속도</td><td>${rec.speedKmh} km/h</td></tr>
      ${rec.bibNumber ? `<tr><td>배번호</td><td>${rec.bibNumber}</td></tr>` : ''}
      ${rec.rankInfo ? `<tr><td>순위</td><td>${rec.rankInfo}</td></tr>` : ''}
      ${rec.avgHeartRate ? `<tr><td>평균 심박수</td><td>${rec.avgHeartRate} bpm</td></tr>` : ''}
      ${rec.calories ? `<tr><td>소모 칼로리</td><td>${rec.calories} kcal</td></tr>` : ''}
      ${rec.memo ? `<tr><td>메모</td><td>${rec.memo}</td></tr>` : ''}
    </table>
  `;

  document.getElementById('detailModal').classList.remove('hidden');
};

function closeDetailModal() {
  document.getElementById('detailModal').classList.add('hidden');
  selectedRecordId = null;
}

document.getElementById('closeModalBtn').addEventListener('click', closeDetailModal);
document.getElementById('closeModalFooterBtn').addEventListener('click', closeDetailModal);
document.getElementById('closeModalBackdrop').addEventListener('click', closeDetailModal);

document.getElementById('deleteRecordBtn').addEventListener('click', async () => {
  if (!selectedRecordId) return;
  if (!confirm('이 운동 기록과 기록증을 삭제하시겠습니까?')) return;
  await deleteRecordFromDB(selectedRecordId);
  allRecords = await getAllRecordsFromDB();
  closeDetailModal();
  refreshAllViews();
  showToast('기록이 삭제되었습니다.');
});

// ------------------------------------------
// 8. 백업 / 복원 / 샘플 데이터
// ------------------------------------------
const backupModal = document.getElementById('backupModal');
document.getElementById('backupBtn').addEventListener('click', () => backupModal.classList.remove('hidden'));
document.getElementById('closeBackupBtn').addEventListener('click', () => backupModal.classList.add('hidden'));
document.getElementById('closeBackupBackdrop').addEventListener('click', () => backupModal.classList.add('hidden'));

document.getElementById('exportJsonBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(allRecords, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `PaceVault_Backup_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('JSON 백업 파일이 다운로드되었습니다.');
});

document.getElementById('importJsonInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const imported = JSON.parse(text);
    if (!Array.isArray(imported)) throw new Error('잘못된 백업 형식');
    for (const item of imported) {
      if (item.id && item.eventName && item.distanceKm) {
        await saveRecordToDB(item);
      }
    }
    allRecords = await getAllRecordsFromDB();
    refreshAllViews();
    backupModal.classList.add('hidden');
    showToast(`${imported.length}건의 기록을 성공적으로 복원했습니다.`);
  } catch (err) {
    showToast('백업 파일을 읽는 중 오류가 발생했습니다.');
  }
});

document.getElementById('loadSampleBtn').addEventListener('click', async () => {
  const samples = [
    {
      id: 'sample_1',
      eventName: '2025 가을 10K 마라톤',
      sportType: '마라톤',
      date: '2025-10-12',
      courseCategory: '10K (10km)',
      distanceKm: 10.0,
      totalSeconds: 3180, // 53:00
      paceSecPerKm: 318,
      speedKmh: 11.32,
      bibNumber: 'B-2041',
      rankInfo: '상위 35%',
      avgHeartRate: 165,
      calories: 640,
      memo: '첫 10km 공식 대회 완주!',
      certificateImage: null
    },
    {
      id: 'sample_2',
      eventName: '2026 신년 하프 마라톤',
      sportType: '마라톤',
      date: '2026-02-22',
      courseCategory: 'Half (21.0975km)',
      distanceKm: 21.0975,
      totalSeconds: 6420, // 01:47:00
      paceSecPerKm: 304.3,
      speedKmh: 11.83,
      bibNumber: 'H-1189',
      rankInfo: '전체 410위',
      avgHeartRate: 168,
      calories: 1380,
      memo: '후반 빌드업 성공, 날씨 쾌청',
      certificateImage: null
    },
    {
      id: 'sample_3',
      eventName: '2026 서울 국제 풀코스 마라톤',
      sportType: '마라톤',
      date: '2026-03-15',
      courseCategory: 'Full (42.195km)',
      distanceKm: 42.195,
      totalSeconds: 13512, // 03:45:12
      paceSecPerKm: 320.23,
      speedKmh: 11.24,
      bibNumber: 'A-0842',
      rankInfo: 'Sub-4 달성',
      avgHeartRate: 164,
      calories: 2790,
      memo: '35km 이후 페이스 유지, 생애 첫 풀코스 완주',
      certificateImage: null
    },
    {
      id: 'sample_4',
      eventName: '양평 그란폰도 사이클 챌린지',
      sportType: '사이클',
      date: '2026-05-10',
      courseCategory: '직접입력',
      distanceKm: 85.4,
      totalSeconds: 11100, // 03:05:00
      paceSecPerKm: 129.98,
      speedKmh: 27.7,
      bibNumber: 'C-512',
      rankInfo: '완주 인증',
      avgHeartRate: 152,
      calories: 2150,
      memo: '획득고도 1,250m 업힐 코스 완주',
      certificateImage: null
    }
  ];

  for (const s of samples) {
    await saveRecordToDB(s);
  }
  allRecords = await getAllRecordsFromDB();
  refreshAllViews();
  backupModal.classList.add('hidden');
  showToast('샘플 운동 기록 4건이 추가되었습니다!');
});

// ------------------------------------------
// 9. 탭 전환 및 초기화
// ------------------------------------------
function switchTab(targetId) {
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));

  document.getElementById(targetId).classList.add('active');
  document.querySelector(`.nav-item[data-target="${targetId}"]`).classList.add('active');

  if (targetId === 'tab-dashboard') {
    renderDashboard();
  }
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.target));
});

function refreshAllViews() {
  renderDashboard();
  renderVaultList();
}

(async function bootstrap() {
  document.getElementById('eventDate').valueAsDate = new Date();
  await initDB();
  allRecords = await getAllRecordsFromDB();
  refreshAllViews();
})();
