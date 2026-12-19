<script setup>
// Распознавание по фото. Пользователь видит снимок со сканером, этапы и прогресс.
//   google — фото открывается в Google Lens, запрос уже в буфере; ответ Google приложение
//            забирает из буфера, когда пользователь возвращается (или по кнопке «Вставить ответ»);
//   api    — всё автоматически через Gemini API.
// Итог — черновик карточки (форма с подставленными данными) или подсказка, что такая машинка уже есть.
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';
import { Camera, PenLine, Plus, RotateCcw, Eye, ClipboardPaste, ExternalLink, Copy, Image as ImageIcon, Globe, ArrowLeftRight } from 'lucide-vue-next';
import {
  prepareImage, askGemini, downloadFirstImage, matchBrand, newBrandDraft, findDuplicate,
  expectedDuration, rememberDuration, RecognizeError,
  loadRecognizeMode, buildGooglePrompt, parseGoogleAnswer
} from '../recognize.js';
import { storage } from '../storage/index.js';
import { filesToImages, imageUrl, changeQuantity, setTrade } from '../collection.js';
import { garageMode } from '../composables/garage.js';
import { closeSheet, openSheet } from '../composables/sheets.js';
import { toast } from '../composables/toast.js';
import { PLACEHOLDER_IMAGE } from '../composables/format.js';

const props = defineProps({ file: { type: File, required: true } });

const isAndroid = Capacitor.getPlatform() === 'android';
const forTrade = garageMode.value === 'trade'; // распознавание запущено на вкладке «На обмен»
const photo = ref(props.file);
const preview = ref('');
const mode = ref('google');
const state = ref('working'); // working | waiting | duplicate | notfound | error
const errorText = ref('');
const errorDetail = ref('');
const duplicate = ref(null);
let draft = null;
let prepared = null; // { dataUrl, base64 } — уменьшенный снимок

// ====== Этапы и прогресс ======
const SEARCH_PHRASES = [
  'Отправляем снимок поисковику',
  'Ищем модель по фото',
  'Сверяем с каталогами коллекционеров',
  'Уточняем производителя',
  'Ищем год выпуска',
  'Ждём окончательный ответ поисковика'
];
// prepare | query | open | search | parse | image | check | done
const phase = ref('prepare');
const elapsed = ref(0);
const expected = ref(expectedDuration());
let searchStart = 0;
let timer = null;

const PHRASES = {
  prepare: 'Готовим снимок',
  query: 'Составляем запрос для Google',
  open: 'Открываем Google',
  parse: 'Разбираем ответ Google',
  image: 'Подбираем фото для карточки',
  check: 'Проверяем ваш гараж',
  done: 'Готово'
};
const phrase = computed(() => {
  if (phase.value !== 'search') return PHRASES[phase.value];
  const i = Math.floor(elapsed.value / expected.value * SEARCH_PHRASES.length);
  return SEARCH_PHRASES[Math.min(i, SEARCH_PHRASES.length - 1)];
});

// Время ответа заранее неизвестно — полоса плавно приближается к концу и не упирается в него
const PROGRESS = { prepare: 4, query: 14, open: 24, parse: 72, image: 88, check: 96, done: 100 };
const progress = computed(() => phase.value === 'search'
  ? 5 + 80 * (1 - Math.exp(-2.3 * elapsed.value / expected.value))
  : PROGRESS[phase.value]);

const remaining = computed(() => {
  if (phase.value === 'done') return '';
  if (phase.value !== 'search') return 'пара секунд';
  const left = Math.round((expected.value - elapsed.value) / 1000) + 3;
  return left > 3 ? `≈ ${left} сек` : 'почти готово';
});

const wait = ms => new Promise(r => setTimeout(r, ms));

// ====== Общий итог: фото, производитель, дубли → черновик ======
let controller = null;
let alive = true;

function fail(err) {
  clearInterval(timer);
  if (!alive || err?.name === 'AbortError') return;
  console.error(err);
  errorText.value = err instanceof RecognizeError ? err.message : 'Что-то пошло не так — попробуйте ещё раз';
  errorDetail.value = err?.detail || (err instanceof RecognizeError ? '' : String(err?.message || err));
  state.value = 'error';
}

async function finish(result) {
  if (!result?.found) { state.value = 'notfound'; return; }
  state.value = 'working';

  phase.value = 'image';
  const [found, [own]] = await Promise.all([downloadFirstImage(result.imageUrls), filesToImages([photo.value])]);
  if (!alive) return;

  phase.value = 'check';
  const brand = matchBrand(result.manufacturer);
  draft = {
    name: result.name,
    modelYear: result.modelYear,
    realYear: result.realYear,
    brandId: brand?.id ?? null,
    newBrand: brand ? null : newBrandDraft(result.manufacturer),
    images: [found, own].filter(Boolean),
    confidence: result.confidence,
    photoFound: !!found
  };
  duplicate.value = findDuplicate(result.name, brand?.id);
  await wait(350);
  phase.value = 'done';
  await wait(450); // показать заполненную полосу
  if (!alive) return;

  if (duplicate.value) state.value = 'duplicate';
  else openDraft();
}

function run() {
  return mode.value === 'api' ? runApi() : runGoogle();
}

// ====== Автоматически: Gemini API ======
async function runApi() {
  controller = new AbortController();
  state.value = 'working';
  phase.value = 'prepare';
  elapsed.value = 0;
  try {
    prepared = await prepareImage(photo.value);
    phase.value = 'search';
    searchStart = performance.now();
    timer = setInterval(() => { elapsed.value = performance.now() - searchStart; }, 200);
    const result = await askGemini(prepared.base64, controller.signal);
    clearInterval(timer);
    if (!alive) return;
    rememberDuration(performance.now() - searchStart);
    await finish(result);
  } catch (err) {
    fail(err);
  }
}

// ====== Через Google в браузере ======
const prompt = buildGooglePrompt();
const clipHint = ref(''); // подсказка, если в буфере не ответ Google
const manualOpen = ref(false);
const manualText = ref('');
let lastClip = '';

async function runGoogle() {
  state.value = 'working';
  phase.value = 'prepare';
  try {
    [prepared] = await Promise.all([prepareImage(photo.value), wait(700)]);
    phase.value = 'query';
    await Promise.all([storage.copyText(prompt), wait(700)]);
    lastClip = prompt;
    phase.value = 'open';
    await wait(500);
    if (!alive) return;
    await openGoogle();
    state.value = 'waiting';
  } catch (err) {
    fail(err);
  }
}

async function openGoogle() {
  const opened = await storage.openImageSearch(prepared.base64).catch(err => { console.error(err); return false; });
  if (!opened && !isAndroid) toast('Не удалось открыть браузер', 'error');
}

async function copyPrompt() {
  await storage.copyText(prompt);
  lastClip = prompt;
  toast('Запрос скопирован');
}

async function copyPhoto() {
  if (await storage.copyImage(prepared.dataUrl)) toast('Фото скопировано — вставьте его в Google (Ctrl+V), затем снова скопируйте запрос');
  else toast('Не удалось скопировать фото', 'error');
}

function acceptAnswer(text) {
  const result = parseGoogleAnswer(text);
  if (!result) return false;
  clipHint.value = '';
  state.value = 'working';
  phase.value = 'parse';
  wait(600).then(() => alive && finish(result)).catch(fail);
  return true;
}

// Забрать ответ из буфера; quiet — без подсказок (автопроверка при возврате в приложение)
async function checkClipboard(quiet = false) {
  if (state.value !== 'waiting') return;
  let text = '';
  try {
    text = await storage.readText();
  } catch (err) {
    console.error(err);
    if (!quiet) clipHint.value = 'Не получилось прочитать буфер — вставьте ответ вручную ниже';
    return;
  }
  if (acceptAnswer(text)) return;
  if (quiet && text === lastClip) return;
  lastClip = text;
  if (text === prompt) clipHint.value = quiet ? '' : 'В буфере пока запрос — вставьте его в Google, дождитесь ответа и скопируйте ответ';
  else if (text) clipHint.value = 'В буфере не ответ Google: скопируйте ответ целиком — со строками «НАЗВАНИЕ», «ПРОИЗВОДИТЕЛЬ»…';
  else if (!quiet) clipHint.value = 'Буфер пуст — скопируйте ответ Google';
}

function onManualDone() {
  if (!acceptAnswer(manualText.value)) clipHint.value = 'Не нашёл в тексте строку «НАЗВАНИЕ: …» — вставьте ответ Google целиком';
}

// Вернулись из браузера → проверяем буфер
const onReturn = () => setTimeout(() => checkClipboard(true), 400);
const onVisibility = () => { if (document.visibilityState === 'visible') onReturn(); };
let resumeListener = null;

// ====== Кнопки итога ======
function openDraft() {
  // «Это другая — создать новую»: форма не должна снова принять её за ту же машинку
  if (state.value === 'duplicate') draft.forceNew = true;
  closeSheet();
  openSheet('form', { draft });
}

// Без распознавания: пустая форма, но со снимком
async function fillManually() {
  const [own] = await filesToImages([photo.value]);
  draft = { images: [own].filter(Boolean) };
  openDraft();
}

function switchToGoogle() {
  mode.value = 'google';
  runGoogle();
}

function addOneMore() {
  changeQuantity(duplicate.value, 1);
  toast(`«${duplicate.value.name}»: теперь ${duplicate.value.quantity} шт.`);
  closeSheet();
}

function addToTrade() {
  setTrade(duplicate.value, true);
  toast(`«${duplicate.value.name}» добавлена в список на обмен`);
  closeSheet();
}

function openExisting() {
  const id = duplicate.value.id;
  closeSheet();
  openSheet('car', { carId: id });
}

function onRetake(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  setPhoto(file);
  run();
}

function setPhoto(file) {
  if (preview.value) URL.revokeObjectURL(preview.value);
  photo.value = file;
  preview.value = URL.createObjectURL(file);
}

onMounted(async () => {
  setPhoto(props.file);
  window.addEventListener('focus', onReturn);
  document.addEventListener('visibilitychange', onVisibility);
  if (Capacitor.isNativePlatform()) resumeListener = await NativeApp.addListener('resume', onReturn);
  mode.value = await loadRecognizeMode();
  run();
});
onBeforeUnmount(() => {
  alive = false;
  controller?.abort();
  clearInterval(timer);
  window.removeEventListener('focus', onReturn);
  document.removeEventListener('visibilitychange', onVisibility);
  resumeListener?.remove();
  if (preview.value) URL.revokeObjectURL(preview.value);
});
</script>

<template>
  <div class="scan">
    <h2>Распознавание</h2>

    <div class="shot" :class="{ scanning: state === 'working' || state === 'waiting', slow: state === 'waiting' }">
      <img :src="preview" alt="Ваш снимок" />
      <div class="frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <div class="beam" aria-hidden="true"></div>
    </div>

    <!-- идёт работа -->
    <div v-if="state === 'working'" class="status" aria-live="polite">
      <Transition name="phrase" mode="out-in">
        <p :key="phrase" class="phrase">{{ phrase }}<span class="dots"><b>.</b><b>.</b><b>.</b></span></p>
      </Transition>
      <div class="bar" role="progressbar" :aria-valuenow="Math.round(progress)" aria-valuemin="0" aria-valuemax="100">
        <div class="bar-fill" :style="{ width: progress + '%' }"></div>
      </div>
      <p class="eta">{{ remaining }}</p>
      <button class="btn btn-ghost btn-block" @click="closeSheet">Отмена</button>
    </div>

    <!-- ждём ответ Google -->
    <div v-else-if="state === 'waiting'" class="status" aria-live="polite">
      <p class="phrase">Ждём ответ от Google<span class="dots"><b>.</b><b>.</b><b>.</b></span></p>
      <div class="bar"><div class="bar-fill pending"></div></div>
      <ol class="steps">
        <li v-if="isAndroid">В меню «Поделиться» выберите <b>Google Lens</b> (или «Google»)</li>
        <li>Нажмите в поле запроса в Google и <b>вставьте</b> его — он уже скопирован</li>
        <li>Когда Google ответит — <b>скопируйте ответ</b> целиком</li>
        <li>Вернитесь сюда — карточка заполнится сама</li>
      </ol>
      <p v-if="clipHint" class="clip-hint">{{ clipHint }}</p>

      <div class="buttons">
        <button class="btn btn-primary" @click="checkClipboard()"><ClipboardPaste />Вставить ответ</button>
        <div class="row">
          <button class="btn" @click="openGoogle"><ExternalLink />Открыть ещё раз</button>
          <button class="btn" @click="copyPrompt"><Copy />Скопировать запрос</button>
        </div>
        <button v-if="!isAndroid" class="btn" @click="copyPhoto"><ImageIcon />Скопировать фото</button>
      </div>

      <div v-if="manualOpen" class="manual">
        <textarea v-model="manualText" class="input" rows="5" placeholder="НАЗВАНИЕ: …&#10;ПРОИЗВОДИТЕЛЬ: …"></textarea>
        <button class="btn btn-primary" :disabled="!manualText.trim()" @click="onManualDone">Готово</button>
      </div>
      <div class="links">
        <button v-if="!manualOpen" class="link-btn" @click="manualOpen = true">Вставить ответ вручную</button>
        <button class="link-btn" @click="closeSheet">Отмена</button>
      </div>
    </div>

    <!-- такая уже есть -->
    <div v-else-if="state === 'duplicate'" class="status">
      <p class="title">Похоже, эта машинка уже есть в гараже</p>
      <div class="existing">
        <img :src="duplicate.images[0] ? imageUrl(duplicate.images[0]) : PLACEHOLDER_IMAGE" alt="" />
        <div>
          <strong>{{ duplicate.name }}</strong>
          <span>{{ duplicate.quantity }} шт.</span>
        </div>
      </div>
      <div class="buttons">
        <button v-if="forTrade && !duplicate.trade" class="btn btn-primary" @click="addToTrade"><ArrowLeftRight />В список на обмен</button>
        <button class="btn" :class="{ 'btn-primary': !forTrade || duplicate.trade }" @click="addOneMore"><Plus />Ещё одна такая (+1)</button>
        <button class="btn" @click="openExisting"><Eye />Открыть карточку</button>
        <button class="btn btn-ghost" @click="openDraft">Это другая — создать новую</button>
      </div>
    </div>

    <!-- не нашли или ошибка -->
    <div v-else class="status">
      <p class="title">{{ state === 'notfound' ? 'Не удалось узнать модель' : errorText }}</p>
      <p v-if="state === 'error' && errorDetail" class="detail">{{ errorDetail }}</p>
      <p v-if="state === 'notfound'" class="hint">Сфотографируйте машинку крупнее и при хорошем свете — или заполните карточку сами.</p>
      <div class="buttons">
        <button v-if="state === 'error'" class="btn btn-primary" @click="run"><RotateCcw />Повторить</button>
        <button v-if="state === 'error' && mode === 'api'" class="btn" @click="switchToGoogle"><Globe />Через Google в браузере</button>
        <label class="btn" :class="{ 'btn-primary': state === 'notfound' }">
          <Camera />Сфотографировать ещё раз
          <input type="file" accept="image/*" capture="environment" hidden @change="onRetake" />
        </label>
        <button class="btn btn-ghost" @click="fillManually"><PenLine />Заполнить вручную</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.scan { display: grid; gap: 16px; }
h2 { margin: 0; font-family: var(--font-display); font-size: 24px; text-transform: uppercase; }

/* ====== Снимок со сканером ====== */
.shot {
  position: relative;
  aspect-ratio: 4 / 3;
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--surface-2);
}
.shot img { width: 100%; height: 100%; object-fit: cover; transition: filter .4s; }
.shot.scanning img { filter: saturate(.6) brightness(.8); }

.frame i {
  position: absolute;
  width: 26px;
  height: 26px;
  border: 3px solid var(--accent);
  opacity: 0;
  transition: opacity .3s;
}
.scanning .frame i { opacity: 1; animation: pulse 1.6s ease-in-out infinite; }
.frame i:nth-child(1) { top: 12px; left: 12px; border-right: none; border-bottom: none; }
.frame i:nth-child(2) { top: 12px; right: 12px; border-left: none; border-bottom: none; }
.frame i:nth-child(3) { bottom: 12px; left: 12px; border-right: none; border-top: none; }
.frame i:nth-child(4) { bottom: 12px; right: 12px; border-left: none; border-top: none; }
@keyframes pulse { 50% { transform: scale(.88); } }

.beam {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 30%;
  opacity: 0;
  background: linear-gradient(to bottom, transparent, rgba(0, 240, 255, .28) 85%, var(--cyan));
  border-bottom: 2px solid var(--cyan);
  box-shadow: 0 6px 18px rgba(0, 240, 255, .5);
}
.scanning .beam { opacity: 1; animation: sweep 2.2s cubic-bezier(.45, 0, .55, 1) infinite alternate; }
@keyframes sweep { from { transform: translateY(-100%); } to { transform: translateY(333%); } }

/* ====== Этапы ====== */
.status { display: grid; gap: 12px; }
.phrase { margin: 0; font-size: 17px; font-weight: 650; min-height: 1.4em; }
.dots b { animation: blink 1.2s infinite; font-weight: inherit; }
.dots b:nth-child(2) { animation-delay: .2s; }
.dots b:nth-child(3) { animation-delay: .4s; }
@keyframes blink { 0%, 100% { opacity: .2; } 40% { opacity: 1; } }
.phrase-enter-active, .phrase-leave-active { transition: opacity .25s, transform .25s var(--ease); }
.phrase-enter-from { opacity: 0; transform: translateY(8px); }
.phrase-leave-to { opacity: 0; transform: translateY(-8px); }

.bar { height: 8px; border-radius: 99px; background: var(--surface-3); overflow: hidden; }
.bar-fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--accent), var(--accent-hot));
  box-shadow: 0 0 12px rgba(252, 238, 10, .5);
  transition: width .4s linear;
}
.eta { margin: -4px 0 0; color: var(--muted); font-size: 13px; text-align: right; }

/* ====== Итог ====== */
.title { margin: 0; font-size: 17px; font-weight: 650; }
.hint { margin: -4px 0 0; color: var(--muted); font-size: 13.5px; line-height: 1.5; }
.buttons { display: grid; gap: 10px; }
.slow .beam { animation-duration: 3.4s; }
.bar-fill.pending { width: 40%; animation: pending 1.8s ease-in-out infinite alternate; }
@keyframes pending { from { margin-left: 0; } to { margin-left: 60%; } }
.steps { margin: 0; padding-left: 22px; display: grid; gap: 6px; color: var(--muted); font-size: 14px; line-height: 1.45; }
.steps b { color: var(--text); }
.clip-hint {
  margin: 0;
  padding: 10px 12px;
  border-radius: 12px;
  background: rgba(255, 0, 60, .1);
  box-shadow: inset 0 0 0 1px rgba(255, 0, 60, .35);
  font-size: 13.5px;
  line-height: 1.45;
}
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.row .btn { font-size: 13.5px; padding-left: 10px; padding-right: 10px; }
.manual { display: grid; gap: 10px; }
.manual textarea { resize: vertical; min-height: 110px; font: inherit; line-height: 1.45; }
.links { display: flex; justify-content: space-between; gap: 12px; }
.link-btn { padding: 0; border: none; background: none; color: var(--muted); font-size: 13px; text-decoration: underline; }
.detail { margin: -4px 0 0; color: var(--faint); font-size: 11.5px; line-height: 1.4; word-break: break-word; white-space: pre-line; user-select: text; }
label.btn { cursor: pointer; }
.existing {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px;
  border-radius: 12px;
  background: var(--surface-2);
}
.existing img { width: 64px; height: 64px; border-radius: 10px; object-fit: cover; }
.existing div { display: grid; gap: 2px; }
.existing span { color: var(--muted); font-size: 13px; }
</style>
